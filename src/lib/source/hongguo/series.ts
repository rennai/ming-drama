import type { EpisodeDetail, PublicData, SeriesDetail, SeriesSummary } from "../types";
import { upstreamFetch } from "@/lib/upstream-proxy";
import { TtlCache, extractLdJson, extractRouterData, webGet, WEB_ORIGIN, WEB_UA } from "./web-base";
import { isSerialFromWeb, normalizeItem, type RawItem } from "./catalog";

/**
 * 分集列表 / 详情 / 公开数据（行为规格 docs/source-spec.md §5、§8）。
 * 数据源分工（2026-11 实测）：
 *  - 播放页 /player/{sid}[/{vid}]：vid_list 分集、accessible_episode_cnt、protectedPlayback、
 *    publicVideoSeo（SEO 直链）、seriesDetail（含 first_visible_time）
 *  - 详情页 /detail?series_id={sid}：detail_page.seriesSocialInfo（评分/点赞/收藏/热度）
 */

interface PageShape {
  protectedPlayback?: boolean;
  publicVideoSeo?: { available?: boolean; itemId?: string; seriesId?: string };
  series_id?: string;
  vid?: string;
  seriesSocialInfo?: {
    rating?: string | number;
    rating_count?: string | number;
    series_like_count?: string | number;
    series_favorite_count?: string | number;
    hot_score_data?: { text?: string };
  };
  seriesDetail?: {
    series_id?: string;
    series_name?: string;
    series_title?: string;
    series_cover?: string;
    series_intro?: string;
    tags?: string[];
    episode_right_text?: string;
    episode_cnt?: number;
    accessible_episode_cnt?: number;
    first_visible_time?: number | string;
    series_episode_info?: { episode_cnt?: number; episode_total_cnt?: number; series_status?: number };
    vid_list?: (string | { vid?: string; vid_index?: number; title?: string })[];
  };
  _relatedDramas?: SeriesSummary[];
}

const pageCache = new TtlCache<PageShape>(5 * 60_000, 64);

function decodeHtmlAttr(raw: string): string {
  return raw
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replaceAll("&#39;", "'")
    .replaceAll("&#x27;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

/**
 * 从官网详情页流式 SSR 脚本（modern-run-router-data-fn）提取「相关作品 / 多季」列表（无需搜索、无风控）。
 */
export function extractRelatedDramas(html: string): SeriesSummary[] {
  const re = /data-fn-args=(['"])([\s\S]*?)\1/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const raw = m[2];
    if (!raw || !raw.includes("relatedDramas")) continue;
    try {
      const parsed = JSON.parse(decodeHtmlAttr(raw)) as unknown;
      if (!Array.isArray(parsed) || parsed[0] !== "detail_page" || parsed[1] !== "recommendations") {
        continue;
      }
      const payload = parsed[2] as { relatedDramas?: RawItem[] } | undefined;
      if (!Array.isArray(payload?.relatedDramas)) continue;
      return payload.relatedDramas
        .map((item) => normalizeItem(item))
        .filter((x): x is SeriesSummary => x !== null);
    } catch {
      /* 跳过格式异常的流式片段 */
    }
  }
  return [];
}

/**
 * 页面 loader 里找目标条目：按内容特征（_layout 条目不含业务字段）。
 * 详情页先认带互动数据字段（seriesSocialInfo：评分、点赞等）的条目，没有再退到带剧集信息的条目
 */
function pickPage(loader: Record<string, PageShape | null>, kind: "player" | "detail"): PageShape | null {
  const entries = Object.entries(loader);
  if (kind === "detail") {
    const hit = entries.find(([, v]) => Boolean(v?.seriesSocialInfo));
    if (hit) return hit[1];
    return entries.find(([, v]) => Boolean(v?.seriesDetail))?.[1] ?? null;
  }
  return (
    entries.find(([, v]) => Boolean(v?.seriesDetail?.vid_list))?.[1] ??
    entries.find(([k]) => /^player_.*\/page$/.test(k))?.[1] ??
    null
  );
}

const isWebRiskPage = (html: string): boolean => /__ac_nonce|byted_acrawler|TTGCaptcha/i.test(html);

async function fetchPage(url: string, kind: "player" | "detail"): Promise<PageShape> {
  return pageCache.get(`${kind}|${url}`, async () => {
    const html = await webGet(url, { referer: `${WEB_ORIGIN}/` });
    const data = extractRouterData(html);
    const loader = (data?.loaderData ?? {}) as Record<string, PageShape | null>;
    const page = pickPage(loader, kind);
    if (!page) {
      if (isWebRiskPage(html)) throw new Error("WEB_RISK_CONTROL");
      throw new Error(kind === "player" ? "PLAYER_SCHEMA" : "DETAIL_SCHEMA");
    }
    if (kind === "detail") {
      page._relatedDramas = extractRelatedDramas(html);
    }
    return page;
  });
}

const playerPage = (sid: string): Promise<PageShape> => fetchPage(`${WEB_ORIGIN}/player/${sid}`, "player");

const detailPage = (sid: string): Promise<PageShape> =>
  fetchPage(`${WEB_ORIGIN}/detail?series_id=${sid}`, "detail");

/** 详情页原生返回的相关剧集/同系列多季列表 */
export async function fetchRelatedDramas(seriesId: string): Promise<SeriesSummary[]> {
  const page = await detailPage(seriesId);
  return page._relatedDramas ?? [];
}

export interface EpisodeListResult {
  episodes: EpisodeDetail[];
  detail: {
    id: string;
    title: string;
    cover: string;
    intro: string;
    tags: string[];
    totalEps: number;
    updatedEps: number;
    status: "fin" | "serial";
    firstPublicDate: string | null;
  };
}

/**
 * 官网页面里的分集编号：纯数字，或 2026-11-27 起的混淆串（`v1_` 加 base64url 字符）。
 * 混淆串只能用在官网线路上（播放页、公开兜底接口），App 接口只认纯数字。
 */
const WEB_EPISODE_ID = /^(?:\d{1,30}|v1_[A-Za-z0-9_-]{16,80})$/;

/** vid_list 里的编号（字符串数组为现行，对象数组为旧结构回退） */
const vidOfEntry = (item: string | { vid?: string } | undefined): string =>
  typeof item === "string" ? item : item?.vid ?? "";

/** 剧集总集数：优先 series_episode_info，其次 episode_cnt，都没有按编号个数算 */
function episodeTotal(d: NonNullable<PageShape["seriesDetail"]>, listed: number): number {
  return d.series_episode_info?.episode_total_cnt ?? d.series_episode_info?.episode_cnt ?? d.episode_cnt ?? listed;
}

export interface WebEpisodeList {
  /** 官网播放页给出的分集编号，下标 i 对应第 i+1 集 */
  vids: string[];
  /** 剧集总集数 */
  total: number;
}

/**
 * 官网播放页给的编号表（行为规格 §5）。2026-11-27 起页面只列公开的前几集（混淆串），
 * 完整的分集编号要向签名库线路要；没装那条线路时，官网线路上只有这些集能播。
 */
export async function fetchWebEpisodeList(seriesId: string): Promise<WebEpisodeList> {
  const d = (await playerPage(seriesId)).seriesDetail ?? {};
  const vids = (d.vid_list ?? []).map(vidOfEntry).filter((vid) => WEB_EPISODE_ID.test(vid));
  return { vids, total: episodeTotal(d, vids.length) };
}

/** 分集列表：vid_list 字符串数组（现行）或对象数组（旧结构回退） */
export async function fetchEpisodeList(seriesId: string): Promise<EpisodeListResult> {
  const page = await playerPage(seriesId);
  const d = page.seriesDetail ?? {};
  const rawList = d.vid_list ?? [];
  const total = episodeTotal(d, rawList.length);
  const serial = isSerialFromWeb(d.episode_right_text, d.series_episode_info);
  const episodes: EpisodeDetail[] = [];
  for (let i = 0; i < Math.max(total, rawList.length); i++) {
    const item = rawList[i];
    const vid = vidOfEntry(item);
    // 对齐上游 8.2：accessible_episode_cnt 只是「官网网页源提供前 N 集」的信息位
    // （上游同款 web_available），不参与锁定；网页源未提供的集由取链链路自动尝试
    // App 片源（docs/source-spec.md §5）。锁定仅指 vid_list 里没有 vid 的未更新/缺集。
    episodes.push({
      ep: i + 1,
      title: (typeof item === "object" && item?.title) || `第 ${i + 1} 集`,
      locked: !vid,
    });
  }
  const updated =
    serial ? extractUpdated(d.episode_right_text) ?? d.episode_cnt ?? total : total;
  return {
    episodes,
    detail: {
      id: String(d.series_id ?? seriesId),
      title: d.series_name ?? d.series_title ?? "",
      cover: d.series_cover ?? "",
      intro: d.series_intro ?? "",
      tags: (d.tags ?? []).slice(0, 4),
      totalEps: total,
      updatedEps: updated || total,
      status: serial ? "serial" : "fin",
      firstPublicDate: firstVisibleDate(d.first_visible_time),
    },
  };
}

function extractUpdated(text?: string): number | null {
  const m = text?.match(/更新至(\d+)集/);
  return m ? Number(m[1]) : null;
}

function firstVisibleDate(raw?: number | string): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = n < 1e12 ? n * 1000 : n;
  return new Date(ms).toISOString().slice(0, 10);
}

/** 公开数据：评分/点赞/热度/首次公开日期（详情页） */
export async function fetchPublicDetails(seriesId: string): Promise<PublicData> {
  const page = await detailPage(seriesId);
  const s = page.seriesSocialInfo ?? {};
  let score: number | null = null;
  if (s.rating !== undefined && s.rating !== "") {
    const n = Number(s.rating);
    if (Number.isFinite(n) && n > 0) score = n;
  }
  return {
    score,
    scoreCount: String(s.rating_count ?? ""),
    likes: String(s.series_like_count ?? ""),
    firstPublicDate: firstVisibleDate(
      (page.seriesDetail as { first_visible_time?: number | string } | undefined)?.first_visible_time,
    ),
  };
}

/** 热度文案（详情页 hot_score_data） */
export async function fetchHeatText(seriesId: string): Promise<string> {
  const page = await detailPage(seriesId).catch(() => null);
  return page?.seriesSocialInfo?.hot_score_data?.text ?? "";
}

export interface WebLinkResult {
  url: string | null;
  /** 官方标注受保护（登录后可看）：匿名链通常仅首集试看 */
  protectedPlayback: boolean;
  reason?: string;
}

/** 官网直链线：从播放页 SEO 数据取公开 MP4（行为规格 §6.1） */
export async function fetchWebPlayUrl(seriesId: string, vid: string): Promise<WebLinkResult> {
  const url = `${WEB_ORIGIN}/player/${seriesId}/${vid}`;
  const html = await webGet(url, { referer: `${WEB_ORIGIN}/`, timeoutMs: 4000 });
  const data = extractRouterData(html);
  const loader = (data?.loaderData ?? {}) as Record<string, PageShape | null>;
  const page = pickPage(loader, "player");
  if (!page) {
    const ld = extractLdJson(html).find((o) => o["@type"] === "VideoObject" && o.contentUrl);
    if (ld) {
      const u = String(ld.contentUrl);
      if (u.includes(`/video/public/${vid}/`)) return { url: unwrap(u), protectedPlayback: false };
    }
    return {
      url: null,
      protectedPlayback: false,
      reason: isWebRiskPage(html) ? "WEB_RISK_CONTROL" : "PLAYER_SCHEMA",
    };
  }
  const seo = page.publicVideoSeo ?? {};
  const seoMatch =
    seo.available && (!seo.itemId || seo.itemId === vid) && (!seo.seriesId || seo.seriesId === seriesId);
  if (seoMatch) {
    const ld = extractLdJson(html).find((o) => o["@type"] === "VideoObject" && o.contentUrl);
    if (ld) {
      const u = String(ld.contentUrl);
      if (u.includes(`/video/public/${vid}/`)) {
        return { url: unwrap(u), protectedPlayback: Boolean(page.protectedPlayback) };
      }
    }
    return {
      url: null,
      protectedPlayback: Boolean(page.protectedPlayback),
      reason: page.protectedPlayback ? "PROTECTED_PLAYBACK" : "NO_PUBLIC_URL",
    };
  }
  return { url: null, protectedPlayback: Boolean(page.protectedPlayback), reason: "SEO_MISMATCH" };
}

function unwrap(u: string): string {
  return u
    .replaceAll("\\u002F", "/")
    .replaceAll("\\u0026", "&")
    .replace(/&?Range=[^&]*/g, "")
    .replace(/&$/, "");
}

/* ---- 官网公开兜底线（行为规格 §6.1-兜底；8.2 行为迁移） ----
 * App 播放模型全链路返回 200/0 字节（风控）时，官网网页播放器仍可经该接口
 * 取得当前公开分集的完整 360p MP4（不是 SEO 页的 10 秒预览）。 */

export interface FallbackLinkResult {
  url: string | null;
  /** true=官网明确「公开片源不提供本集」（如锁定集）→ 终止回退链，提示需官方 App */
  publicLimited: boolean;
  reason?: string;
}

/** 兜底媒体地址校验：https 公网 CDN（qznovelvod/fqnovelvod/douyinvod.com）且未过期 */
export function validateFallbackMedia(u: string, urlExpire?: number): boolean {
  let m: URL;
  try {
    m = new URL(u);
  } catch {
    return false;
  }
  if (m.protocol !== "https:" || m.username || m.password) return false;
  if (!/(^|\.)(?:qznovelvod|fqnovelvod|douyinvod)\.com$/i.test(m.hostname)) return false;
  if (Number.isFinite(urlExpire) && urlExpire! > 0 && urlExpire! * 1000 <= Date.now() + 5000) return false;
  return true;
}

export async function fetchPublicFallbackPlayUrl(vid: string): Promise<FallbackLinkResult> {
  if (!WEB_EPISODE_ID.test(String(vid))) return { url: null, publicLimited: false, reason: "BAD_VID" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await upstreamFetch(`${WEB_ORIGIN}/api/video/protected/fallback-play-info`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "user-agent": WEB_UA,
        accept: "application/json",
        "content-type": "application/json",
        referer: `${WEB_ORIGIN}/`,
      },
      body: JSON.stringify({ item_id: String(vid) }),
    });
    if (Number(res.headers.get("content-length") ?? "0") > 64 * 1024) {
      return { url: null, publicLimited: false, reason: "PAYLOAD_TOO_LARGE" };
    }
    const text = await res.text();
    if (text.length > 64 * 1024) return { url: null, publicLimited: false, reason: "PAYLOAD_TOO_LARGE" };
    type FallbackPayload = {
      main_url?: string;
      url_expire?: number | string;
      base_resp?: { StatusCode?: number | string; code?: number | string };
      error?: string;
    };
    let payload: FallbackPayload | null = null;
    try {
      payload = JSON.parse(text) as FallbackPayload;
    } catch {
      return { url: null, publicLimited: false, reason: "BAD_JSON" };
    }
    const code = Number(payload?.base_resp?.StatusCode ?? payload?.base_resp?.code ?? 0);
    // 非 200（实测公开兜底对非公开集返回 403+public_fallback_unavailable）与业务码非 0 统一进入失败分支
    if (res.status !== 200 || code !== 0) {
      const upstream = String(payload?.error ?? "").trim();
      return {
        url: null,
        publicLimited: upstream === "public_fallback_unavailable",
        reason: upstream ? `UPSTREAM_${upstream}` : `HTTP_${res.status}/CODE_${code}`,
      };
    }
    const expire = Number(payload?.url_expire);
    const main = String(payload?.main_url ?? "");
    if (!validateFallbackMedia(main, Number.isFinite(expire) ? expire : undefined)) {
      return { url: null, publicLimited: false, reason: "INVALID_MEDIA" };
    }
    return { url: main, publicLimited: false };
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return { url: null, publicLimited: false, reason: m };
  } finally {
    clearTimeout(timer);
  }
}

/** 上新公开日期 */
export async function fetchReleaseDate(seriesId: string): Promise<string | null> {
  const { detail } = await fetchEpisodeList(seriesId);
  return detail.firstPublicDate;
}

/** 详情聚合（播放页分集与详情页互动数据并行请求，省一次串行 RTT） */
export async function fetchSeriesDetail(seriesId: string): Promise<SeriesDetail> {
  const [{ episodes, detail }, detailPageRes] = await Promise.all([
    fetchEpisodeList(seriesId),
    detailPage(seriesId).catch(() => null),
  ]);
  let publicData: PublicData = {
    score: null,
    scoreCount: "",
    likes: "",
    firstPublicDate: detail.firstPublicDate,
  };
  let heat = "";
  if (detailPageRes) {
    const s = detailPageRes.seriesSocialInfo ?? {};
    let score: number | null = null;
    if (s.rating !== undefined && s.rating !== "") {
      const n = Number(s.rating);
      if (Number.isFinite(n) && n > 0) score = n;
    }
    publicData = {
      score,
      scoreCount: String(s.rating_count ?? ""),
      likes: String(s.series_like_count ?? ""),
      firstPublicDate:
        firstVisibleDate(
          (detailPageRes.seriesDetail as { first_visible_time?: number | string } | undefined)?.first_visible_time,
        ) ?? detail.firstPublicDate,
    };
    heat = s.hot_score_data?.text ?? "";
  }
  const summary: SeriesSummary = {
    id: detail.id,
    source: "hongguo",
    title: detail.title,
    cover: detail.cover,
    tags: detail.tags,
    status: detail.status,
    updatedEps: detail.updatedEps,
    totalEps: detail.totalEps,
    heat: heat.replace(/热度$/, "") || "—",
  };
  return { summary, desc: detail.intro, episodes, publicData };
}
