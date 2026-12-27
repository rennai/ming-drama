import type { PlayLinkOptions, SourceAdapter } from "../adapter";
import {
  isPlayableVariant,
  type CatalogResult,
  type ChannelDef,
  type DownloadItem,
  type FilterOption,
  type PlayLinkResult,
  type QualityVariant,
  type SearchGroup,
  type SeriesDetail,
  type SeriesSummary,
} from "../types";
import * as catalogMod from "./catalog";
import { searchWeb, HongguoSearchError } from "./search";
import {
  fetchRelatedDramas,
  fetchReleaseDate,
  fetchSeriesDetail,
  fetchPublicFallbackPlayUrl,
  fetchWebEpisodeList,
  fetchWebPlayUrl,
} from "./series";
import { parseSeasonInfo, rankSequelCandidates } from "../sequel";
import { SDK_BATCH, getSdkClient, type SdkVideo } from "./sdk-client";
import { parseSdkModel } from "./sdk-model";
import { shapePlayLink } from "@/lib/play-link";
import { assertPublicHttpUrl } from "@/lib/media-guard";
import { WEB_ORIGIN, TtlCache } from "./web-base";

/**
 * 找剧页红果一级频道与榜单声明（行为规格 docs/source-spec.md §1）：
 *  - 真人 / 漫剧 / AI：走官网分类页 /category/{id}[/{genre}]，动态下发官网 selectorList 题材标签
 *  - 榜单：走官网榜单页 /rank/{board}，含热播总榜、真实新剧榜、分频道热播、口碑榜、热搜榜
 */
export const HONGGUO_BOARDS: FilterOption[] = [
  { id: "hot-drama", label: "热播总榜" },
  { id: "new-drama", label: "新剧榜" },
  { id: "hot-real-drama", label: "真人热播" },
  { id: "hot-comic-drama", label: "漫剧热播" },
  { id: "hot-ai-drama", label: "AI热播" },
  { id: "prestige-drama", label: "口碑榜" },
  { id: "hot-search-drama", label: "热搜榜" },
];

export const HONGGUO_CHANNELS: ChannelDef[] = [
  { id: "real-drama", label: "真人", subLabel: "题材" },
  { id: "comic-drama", label: "漫剧", subLabel: "题材" },
  { id: "ai-drama", label: "AI", subLabel: "题材" },
  { id: "rank", label: "榜单", subLabel: "榜单", subOptions: HONGGUO_BOARDS },
];

/** 批量取链熔断阈值：连续这么多集各线路都取不到后，其余集不再请求上游 */
const APP_LINE_DOWN_BREAK = 3;

const BYTEVC2_ONLY_REASON =
  "此集仅提供 ByteVC2 编码流,浏览器无解码方案(与官方 Web 行为一致)。可尝试其他集或等待转码源。";

/** App 接口认的分集编号：纯数字 */
const APP_EPISODE_ID = /^\d{1,30}$/;

/**
 * 一部剧的分集编号（下标 i 对应第 i+1 集）。
 * 官网播放页自 2026-11-27 起只列公开的前几集，编号还是混淆串（只能用在官网线路上）；
 * 完整的编号表由签名库线路从 App 详情接口取（行为规格 §12.10）。
 */
interface EpisodeIds {
  /** 官网播放页给的（混淆串或纯数字） */
  web: string[];
  /** 完整的纯数字编号表：签名库线路与旧 App 线路用 */
  app: string[];
  /** 没拿到完整编号表的原因；拿到了（或页面自己就给了完整表）时为 null */
  appFailure: string | null;
}

/** 官网只公开前 N 集时，告诉用户其余集靠的是什么、缺的是什么 */
const webOnlyReason = (listed: number, why: string): string =>
  `官网只公开前 ${listed} 集，其余集要靠「官方签名库执行」线路（${why}）`;

interface SdkVariantsOutcome {
  variants: QualityVariant[] | null;
  failure: string | null;
  bytevc2Only: boolean;
}

/**
 * 红果来源适配器（真实实现）：
 *  - 目录/榜单/题材/翻页：官网分类页 + 榜单页（规格 §1）
 *  - 搜索：官网搜索；无结果时 App 搜索兜底 + 上新补搜（规格 §4）
 *  - 分集/详情/公开数据/公开日期：官网播放页 + 详情页（规格 §5、§8）；完整分集编号表来自签名库线路
 *  - 取链：官方签名库线路（规格 §12，独立进程，未安装时停用）→ 官网直链（§6.1）→ 官网公开兜底
 *    → App 签名链（§6.2；该链路的签名是语义近似值，实际取不到时如实回退）
 */

class HongguoAdapter implements SourceAdapter {
  id = "hongguo";
  label = "红果";
  site = WEB_ORIGIN;
  channels(): ChannelDef[] {
    return HONGGUO_CHANNELS;
  }
  categories(): string[] {
    return [];
  }
  sorts(): ("hot" | "new")[] {
    // 官网分类页与榜单页均不支持排序参数（实测 ?sort_type=2 返回 404）；最新剧由「榜单 › 新剧榜」承接
    return [];
  }
  async catalog(opts: {
    category: string;
    genre?: string;
    page: number;
    sort: "hot" | "new";
  }): Promise<CatalogResult> {
    if (opts.category === "rank") {
      const board = opts.genre && catalogMod.BOARDS.includes(opts.genre as (typeof catalogMod.BOARDS)[number])
        ? opts.genre
        : "hot-drama";
      const r = await catalogMod.catalog({ category: board, page: opts.page });
      return { items: r.items, page: opts.page, hasMore: r.hasMore, totalPages: r.totalPages, source: this.id };
    }
    const r = await catalogMod.catalog({
      category: opts.category,
      page: opts.page,
      genre: opts.genre || undefined,
    });
    const genres: FilterOption[] | undefined = r.genres?.length
      ? [{ id: "", label: "全部" }, ...r.genres.map((g) => ({ id: g.slug, label: g.label }))]
      : undefined;
    return {
      items: r.items,
      page: opts.page,
      hasMore: r.hasMore,
      totalPages: r.totalPages,
      source: this.id,
      ...(genres ? { genres } : {}),
    };
  }
  async search(q: string): Promise<SearchGroup> {
    try {
      const items = await searchWeb(q);
      return { source: this.id, sourceLabel: this.label, items, hasMore: false };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const kind = e instanceof HongguoSearchError ? e.kind : "unknown";
      console.error(`[hongguo/search] failed (${kind}): ${msg}`);
      return { source: this.id, sourceLabel: this.label, items: [], hasMore: false, failed: true };
    }
  }
  async detail(id: string): Promise<SeriesDetail> {
    const detail = await fetchSeriesDetail(id);
    // 官网页面只列了公开的前几集时（2026-11-27 起），其余已更新的集能不能播取决于签名库线路：
    // 线路可用就不标锁定，点播时再向它要这一集的编号（这里不等它，详情接口还有不看分集的调用方）；
    // 线路不可用时这些集确实播不了，原因要说明白，不能笼统地说成「未更新」
    const { vids } = await fetchWebEpisodeList(id);
    if (!vids.length || vids.every((vid) => APP_EPISODE_ID.test(vid))) return detail;
    const updated = detail.summary.updatedEps;
    let changed = false;
    const episodes = detail.episodes.map((episode) => {
      if (!episode.locked || episode.ep <= vids.length || episode.ep > updated) return episode;
      changed = true;
      return getSdkClient()
        ? { ...episode, locked: false }
        : { ...episode, lockedReason: webOnlyReason(vids.length, "未安装") };
    });
    return changed ? { ...detail, episodes } : detail;
  }
  /**
   * 详情页打开时顺手把完整编号表备好（不等待）：签名服务闲置后要冷启动，
   * 等用户点播时再取就得干等几秒；页面给了完整编号表时这里什么都不做。
   */
  prefetchPlay(id: string): void {
    void this.episodeIdsOf(id).catch(() => {});
  }
  async playLink(
    id: string,
    ep: number,
    quality: string,
    _userId?: string,
    opts?: PlayLinkOptions,
  ): Promise<PlayLinkResult> {
    return (await this.resolveLink(id, ep, quality, opts)).link;
  }

  /**
   * 取链：可选外部签名服务（启用时）→ 官网直链 → 官网公开兜底（顺序见 decisions #47、#73）。
   * lineDown=true 表示全部线路都没拿到——线路级故障而不是某一集的问题，批量取链据此熔断。
   * skipSdk=true 时外部签名服务只读缓存、不发新请求（批量下载已经按批要过模型）。
   * refresh=true 时清掉本集对应的签名库模型缓存后再重新取链。
   * 官网线路用页面给的编号（可能是混淆串），外部签名服务用纯数字编号。
   */
  private async resolveLink(
    id: string,
    ep: number,
    quality: string,
    opts: PlayLinkOptions & { skipSdk?: boolean; batchSdkFailure?: string | null } = {},
  ): Promise<{ link: PlayLinkResult; lineDown: boolean }> {
    const { skipSdk = false, refresh, batchSdkFailure, measure = (_stage, run) => run() } = opts;
    const fine = (link: PlayLinkResult) => ({ link, lineDown: false });
    const down = (link: PlayLinkResult) => ({ link, lineDown: true });
    const sdk = getSdkClient();
    const degraded = !refresh && !skipSdk && Boolean(sdk?.isDegraded?.());

    // 签名服务最近刚失败或冷却中时，公开集先查官网分集列表，避免为公开集再去冷等/触发重握手
    let ids: EpisodeIds | null = null;
    if (degraded && !this.episodeIdsCache.peek(id)) {
      const web = await measure("episodes", () => fetchWebEpisodeList(id))
        .then((r) => r.vids)
        .catch(() => null);
      if (web && web[ep - 1]) {
        ids = { web, app: [], appFailure: null };
      }
    }
    ids ??= await measure("episodes", () => this.episodeIdsOf(id));

    const appVid = ids.app[ep - 1];
    const webVid = ids.web[ep - 1];
    if (!appVid && !webVid) {
      // 页面只列了公开的前几集、完整的编号表又没拿到：这一集不是没更新，是线路不可用
      const withheld = ids.appFailure !== null && ep > ids.web.length;
      return fine({
        url: "",
        quality,
        codec: "",
        variants: [],
        unplayable: true,
        unplayableReason: withheld ? webOnlyReason(ids.web.length, ids.appFailure ?? "未安装") : "未找到该集（可能未更新或已下架）",
      });
    }
    // 线路 0：可选外部签名服务（多档画质；独立进程，未配置时停用；按滑动窗口批量预取最多 8 集）
    if (refresh && appVid) {
      sdk?.invalidate?.(appVid);
    }
    let sdkOutcome: SdkVariantsOutcome = { variants: null, failure: null, bytevc2Only: false };
    if (appVid) {
      if (degraded && webVid && !sdk?.cached(appVid)) {
        sdkOutcome = { variants: null, failure: "冷却降级（优先走官网公开流）", bytevc2Only: false };
      } else {
        const windowVids = ids.app.slice(ep - 1, ep - 1 + SDK_BATCH);
        sdkOutcome = await measure("sdk", () => this.sdkVariants(appVid, skipSdk, windowVids));
      }
    }
    if (sdkOutcome.variants) {
      return fine({
        url: sdkOutcome.variants[0]!.url,
        quality: sdkOutcome.variants[0]!.quality,
        codec: sdkOutcome.variants[0]!.codec,
        variants: sdkOutcome.variants,
      });
    }
    // 线路 1：官网直链（单档公开流）。页面标了「受保护播放」时这条地址只是 10 秒试看（2026-11-27 实测），不作整集使用
    const web = webVid ? await measure("web", () => fetchWebPlayUrl(id, webVid)).catch(() => null) : null;
    if (web?.url && !web.protectedPlayback) {
      const guard = await assertPublicHttpUrl(web.url);
      if (guard.ok) {
        return fine({
          url: web.url,
          quality: "360P",
          codec: "h264",
          variants: [
            { quality: "360P", codec: "h264", width: 640, height: 360, encrypted: false, url: web.url },
          ],
          fallbackUsed: quality !== "auto" && quality !== "360P",
        });
      }
    }
    const webNote = !webVid ? "-" : web?.protectedPlayback ? "只有试看流" : (web?.reason ?? "请求失败");
    // 线路 2：官网公开兜底（§6.1-兜底；整集 360p，页面给了编号的集才能问）
    const fb = webVid ? await measure("fallback", () => fetchPublicFallbackPlayUrl(webVid)).catch(() => null) : null;
    if (fb?.url) {
      const guard = await assertPublicHttpUrl(fb.url);
      if (guard.ok) {
        return fine({
          url: fb.url,
          quality: "360P",
          codec: "h264",
          variants: [
            { quality: "360P", codec: "h264", width: 360, height: 640, encrypted: false, url: fb.url },
          ],
          fallbackUsed: quality !== "auto" && quality !== "360P",
        });
      }
    }
    const sdkFailure = skipSdk && batchSdkFailure ? batchSdkFailure : sdkOutcome.failure;
    // 全部线路都没拿到
    return down({
      url: "",
      quality,
      codec: sdkOutcome.bytevc2Only ? "bytevc2" : "",
      variants: [],
      unplayable: true,
      unplayableReason: sdkOutcome.bytevc2Only
        ? BYTEVC2_ONLY_REASON
        : `各取源线路都未取得本集片源（签名库:${
            appVid ? (sdkFailure ?? "未启用") : "没有分集编号"
          } 官网:${webNote} 兜底:${fb?.reason ?? "-"}）。本集暂时无法播放，可在官方 App 观看。`,
    });
  }

  private episodeIdsCache = new TtlCache<EpisodeIds>(5 * 60_000, 64);

  /**
   * 一部剧的分集编号（行为规格 §5、§12.10）。
   * 页面给的编号全是纯数字时它就是完整表（旧形状），两条线路直接用；
   * 出现混淆串或官网风控失效时，向签名库线路要完整编号表，瞬态失败不进缓存。
   */
  private episodeIdsOf(id: string): Promise<EpisodeIds> {
    return this.episodeIdsCache.get(
      id,
      async () => {
        let web: string[] = [];
        let webError: unknown = null;
        try {
          web = (await fetchWebEpisodeList(id)).vids;
        } catch (error) {
          webError = error;
        }
        if (web.length > 0 && web.every((vid) => APP_EPISODE_ID.test(vid))) {
          return { web, app: web, appFailure: null };
        }
        const sdk = getSdkClient();
        if (!sdk) {
          if (webError) throw webError;
          return { web, app: [], appFailure: "未安装" };
        }
        try {
          return { web, app: await sdk.episodeVids(id), appFailure: null };
        } catch (error) {
          if (webError) throw webError;
          return { web, app: [], appFailure: sdk.describe(error) };
        }
      },
      { shouldCache: (v) => v.appFailure === null || v.appFailure === "未安装" },
    );
  }

  /**
   * 官方签名库线路（规格 §12.10）：返回浏览器可用的档位（已过公网校验）。
   * 优先读已缓存模型；未命中时按滑动窗口向签名服务批量要最多 8 集模型。
   * 线路停用、熔断中、没取到或没有可用档位时返回 null，由后续线路接手。
   */
  private async sdkVariants(
    vid: string,
    cacheOnly: boolean,
    windowVids: readonly string[] = [vid],
  ): Promise<SdkVariantsOutcome> {
    const sdk = getSdkClient();
    if (!sdk) {
      return { variants: null, failure: null, bytevc2Only: false };
    }
    let hit: SdkVideo | undefined = sdk.cached(vid);
    if (!hit && !cacheOnly) {
      try {
        const batch = windowVids.length ? windowVids : [vid];
        hit = (await sdk.resolveMany(batch)).videos.get(vid);
      } catch (e) {
        return { variants: null, failure: sdk.describe(e), bytevc2Only: false };
      }
    }
    if (!hit) {
      return { variants: null, failure: cacheOnly ? "本批未取到模型" : "未返回该集的播放模型", bytevc2Only: false };
    }
    const parsed = parseSdkModel(hit.model, hit.contentKeys);
    const playable: QualityVariant[] = [];
    for (const variant of parsed) {
      if (!isPlayableVariant(variant)) continue;
      if (!(await assertPublicHttpUrl(variant.url)).ok) continue;
      if (variant.backupUrl && !(await assertPublicHttpUrl(variant.backupUrl)).ok) {
        const { backupUrl: _drop, ...clean } = variant;
        playable.push(clean);
      } else {
        playable.push(variant);
      }
    }
    if (playable.length) return { variants: playable, failure: null, bytevc2Only: false };
    // 只有 ByteVC2 档时记下来：后面的线路也拿不到的话，用它作为失败原因
    const bytevc2Only = parsed.some((variant) => variant.codec === "bytevc2");
    return { variants: null, failure: "没有浏览器可用的档位", bytevc2Only };
  }

  async downloadLinks(id: string, eps: number[], quality: string, fileNames: string[]): Promise<DownloadItem[]> {
    const out: DownloadItem[] = [];
    // 先按批向签名库线路要模型（一批 8 个共用一次证明值，结果进客户端缓存）；
    // 之后逐集取链时命中的直接用，没命中的只走官网线路，不再逐集打扰签名服务。
    const batched = new Set<number>();
    let batchSdkFailure: string | null = null;
    const sdk = getSdkClient();
    if (sdk) {
      const ids = await this.episodeIdsOf(id).catch(() => null);
      const pairs: Array<[number, string]> = [];
      for (const ep of eps) {
        const vid = ids?.app[ep - 1];
        if (vid) pairs.push([ep, vid]);
      }
      for (let at = 0; at < pairs.length; at += SDK_BATCH) {
        const batch = pairs.slice(at, at + SDK_BATCH);
        for (const [ep] of batch) batched.add(ep);
        try {
          await sdk.resolveMany(batch.map(([, vid]) => vid));
        } catch (e) {
          batchSdkFailure = sdk.describe(e);
          break; // 线路整体不可用：剩下的集直接走官网线路
        }
      }
    }
    // 连续多集各线路都取不到时，同一批次内继续逐集请求只会得到同样结果，
    // 还会对上游打出必然失败的请求。达到阈值后其余集不再请求，由用户稍后重试。
    let downStreak = 0;
    for (let i = 0; i < eps.length; i++) {
      const ep = eps[i]!;
      const fileName = fileNames[i] ?? `第${ep}集.mp4`;
      if (downStreak >= APP_LINE_DOWN_BREAK) {
        out.push({
          ep,
          url: "",
          fileName,
          ok: false,
          reason: `前 ${APP_LINE_DOWN_BREAK} 集各取源线路均未取得片源，本集未再请求上游，可稍后重试。`,
        });
        continue;
      }
      const { link, lineDown } = await this.resolveLink(id, ep, quality, { skipSdk: batched.has(ep), batchSdkFailure });
      downStreak = lineDown ? downStreak + 1 : 0;
      if (link.unplayable) {
        out.push({
          ep,
          url: "",
          fileName,
          ok: false,
          reason: link.unplayableReason,
        });
        continue;
      }
      // 按用户选定清晰度选档（720P/540P/1080P/auto），并带加密流密钥交给浏览器解密
      const shaped = shapePlayLink(link, quality);
      if (!shaped.ok) {
        out.push({
          ep,
          url: "",
          fileName,
          ok: false,
          reason: shaped.reason,
        });
        continue;
      }
      out.push({
        ep,
        url: shaped.body.url,
        fileName,
        ok: true,
        reason: undefined,
        ...(shaped.body.encrypted ? { encrypted: true } : {}),
        ...(shaped.body.key ? { key: shaped.body.key } : {}),
        ...(shaped.body.backupUrl ? { backupUrl: shaped.body.backupUrl } : {}),
      });
    }
    return out;
  }
  async sequel(id: string): Promise<SeriesSummary[]> {
    // 并行取官网详情页原生相关作品（无风控）与剧名主干；同时用主干搜官网补充其余季
    const [detailRes, relatedRes] = await Promise.allSettled([
      this.detail(id),
      fetchRelatedDramas(id),
    ]);
    const title = detailRes.status === "fulfilled" ? detailRes.value.summary.title : "";
    const related = relatedRes.status === "fulfilled" ? relatedRes.value : [];
    const { stem } = parseSeasonInfo(title);
    const searched = stem.length >= 2 ? await searchWeb(stem).catch(() => [] as SeriesSummary[]) : [];
    if (!title) return related.filter((s) => s.id !== id).slice(0, 12);
    return rankSequelCandidates(id, title, [...related, ...searched]);
  }
  async releaseDates(id: string): Promise<string | null> {
    return fetchReleaseDate(id);
  }
}

export const adapter: SourceAdapter = new HongguoAdapter();
