import type { SourceAdapter } from "../adapter";
import type {
  CatalogResult,
  PlayLinkResult,
  PublicData,
  SearchGroup,
  SeriesDetail,
  SeriesSummary,
} from "../types";
import { assertPublicHttpUrl } from "@/lib/media-guard";
import { findSequelsBySearch } from "../sequel";
import { TtlCache } from "../ttl-cache";

/**
 * 西饭来源（行为规格 docs/source-spec.md §10.1）。
 * host xifan-api-cn.youlishipin.com；封套 ret===0 + result；内容按 elements 分块。
 */

const HOST = "https://xifan-api-cn.youlishipin.com";
const COMMON = { version: "2001001", androidVersionCode: "28" };
/** 分类列表每页条数（上游固定） */
const PAGE_SIZE = 30;

/** 分类目录项：列表请求必须带其中一项作条件 */
interface XfCategory {
  name: string;
  categoryId: number;
  version: number;
}

/**
 * 找剧「题材」选项 → 上游快捷分类（上游没有「全部」，默认第一项）。
 * 选项与请求参数同源，避免页面传的名称与接口要的分类对不上。
 */
const CATEGORIES: XfCategory[] = [
  { name: "都市", categoryId: 68, version: 1 },
  { name: "青春", categoryId: 68, version: 1 },
  { name: "现代言情", categoryId: 81, version: 1 },
  { name: "豪门", categoryId: 81, version: 1 },
  { name: "大女主", categoryId: 80, version: 1 },
  { name: "逆袭", categoryId: 79, version: 1 },
  { name: "打脸虐渣", categoryId: 79, version: 1 },
  { name: "穿越", categoryId: 81, version: 1 },
];
const DEFAULT_CATEGORY = CATEGORIES[0]!;

interface XfResp<T> {
  ret?: number;
  result?: T;
}

/** 元素块：dataType 标明类型，contents 是块内条目 */
interface XfElement<T> {
  dataType?: string;
  contents?: T[];
}

interface XfDrama {
  duanjuId?: string;
  title?: string;
  coverImageUrl?: string;
  desc?: string;
  total?: number;
  /** over=完结 updating=连载 */
  updateStatus?: string;
  /** 内容方代号（huabo、jiuzhou…），取详情时必填 */
  source?: string;
  categories?: string[];
  /** up=上架 down=下架 */
  status?: string;
  /** 热度文案，如 9.6万 */
  playViewText?: string;
  episodeList?: {
    episodeId?: string;
    index?: number;
    title?: string;
    unlock?: boolean;
    /** normal=正片 missEpisode=缺集 */
    bizType?: string;
    playUrl?: string;
  }[];
}

type XfDramaContent = { duanjuVo?: XfDrama };
type XfElements<T> = { elements?: XfElement<T>[] };

async function xfGet<T>(path: string, params: Record<string, string>): Promise<T> {
  const res = await fetch(`${HOST}${path}?${new URLSearchParams({ ...COMMON, ...params })}`, {
    signal: AbortSignal.timeout(8000),
    headers: { "user-agent": "Mozilla/5.0" },
  });
  if (!res.ok) throw new Error(`XIFAN_HTTP_${res.status}`);
  const data = (await res.json()) as XfResp<T>;
  if (data.ret !== 0) throw new Error(`XIFAN_RET_${data.ret}`);
  return data.result as T;
}

/** 取出某一类型元素块里的条目 */
function contentsOf<T>(r: XfElements<T> | undefined, dataType: string): T[] {
  return (r?.elements ?? []).filter((e) => e.dataType === dataType).flatMap((e) => e.contents ?? []);
}

function norm(d: XfDrama | undefined): SeriesSummary | null {
  const title = (d?.title ?? "").replace(/<[^>]+>/g, "").trim();
  if (!d?.duanjuId || !d.source || !title) return null;
  const total = d.total ?? 0;
  const serial = d.updateStatus === "updating";
  return {
    id: `${d.source}:${d.duanjuId}`,
    source: "xifan",
    title,
    cover: d.coverImageUrl ?? "",
    tags: (d.categories ?? []).slice(0, 4),
    status: serial ? "serial" : "fin",
    updatedEps: total,
    totalEps: serial ? 0 : total,
    heat: d.playViewText ?? "",
  };
}

const EMPTY_PUBLIC: PublicData = { score: null, scoreCount: "", likes: "", firstPublicDate: null };

/** 同一页先后两次请求的条目可能不同（上游按推荐位轮换）：短期内固定同一份，翻页来回不跳变 */
const listCache = new TtlCache<XfElements<XfDramaContent>>(120_000, 32);

/** 剧集 ID 形如 {内容方}:{duanjuId} */
async function fetchDrama(id: string): Promise<XfDrama> {
  const at = id.indexOf(":");
  if (at <= 0 || at === id.length - 1) throw new Error("XIFAN_BAD_ID");
  return xfGet("/xifan/drama/getDuanjuInfo", { source: id.slice(0, at), duanjuId: id.slice(at + 1) });
}

class XifanAdapter implements SourceAdapter {
  id = "xifan";
  label = "西饭";
  categories(): string[] {
    return CATEGORIES.map((c) => c.name);
  }
  sorts(): ("hot" | "new")[] {
    return [];
  }
  async catalog(opts: { category: string; page: number }): Promise<CatalogResult> {
    const picked = CATEGORIES.find((c) => c.name === opts.category) ?? DEFAULT_CATEGORY;
    const offset = (opts.page - 1) * PAGE_SIZE;
    const r = await listCache.get(`${picked.categoryId}:${picked.name}:${offset}`, () =>
      xfGet<XfElements<XfDramaContent>>("/xifan/drama/portalPage", {
        reqType: "aggregationPage",
        offset: String(offset),
        categoryId: String(picked.categoryId),
        categoryNames: picked.name,
        categoryVersion: String(picked.version),
      }),
    );
    const rows = contentsOf(r, "aggregationPage").filter((c) => c.duanjuVo?.status !== "down");
    const seen = new Set<string>();
    const items: SeriesSummary[] = [];
    for (const row of rows) {
      const s = norm(row.duanjuVo);
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        items.push(s);
      }
    }
    return { items, page: opts.page, hasMore: rows.length >= PAGE_SIZE, source: this.id };
  }
  async search(q: string): Promise<SearchGroup> {
    const r = await xfGet<XfElements<XfDramaContent>>("/xifan/search/getSearchList", {
      keyword: q,
      pageIndex: "1",
    });
    const items = contentsOf(r, "dramaSearchList")
      .map((c) => norm(c.duanjuVo))
      .filter((s): s is SeriesSummary => s !== null);
    return { source: this.id, sourceLabel: this.label, items, hasMore: false };
  }
  async detail(id: string): Promise<SeriesDetail> {
    const d = await fetchDrama(id);
    const summary = norm(d);
    if (!summary) throw new Error("XIFAN_NOT_FOUND");
    const episodes = (d.episodeList ?? []).map((e, i) => {
      const ep = e.index ?? i + 1;
      // 缺集、未解锁、没有播放地址的集都不能播
      const locked = e.bizType === "missEpisode" || e.unlock !== true || !e.playUrl;
      return {
        ep,
        title: e.title || `第 ${ep} 集`,
        locked,
        lockedReason: locked
          ? e.bizType === "missEpisode"
            ? "缺集"
            : e.unlock !== true
              ? "付费内容（未解锁）"
              : "暂无播放地址"
          : undefined,
      };
    });
    return {
      summary: { ...summary, updatedEps: episodes.length || summary.updatedEps },
      desc: d.desc ?? "",
      episodes,
      publicData: EMPTY_PUBLIC,
    };
  }
  async playLink(id: string, ep: number, quality: string): Promise<PlayLinkResult> {
    const e = (await fetchDrama(id)).episodeList?.find((x) => x.index === ep);
    const url = e?.unlock === true ? (e.playUrl ?? "") : "";
    if (!url) {
      return {
        url: "",
        quality,
        codec: "",
        variants: [],
        unplayable: true,
        unplayableReason: "该集未解锁或无播放地址",
      };
    }
    const guard = await assertPublicHttpUrl(url);
    if (!guard.ok) {
      return { url: "", quality, codec: "", variants: [], unplayable: true, unplayableReason: guard.reason };
    }
    return {
      url,
      quality,
      codec: "h264",
      variants: [{ quality: "720P", codec: "h264", width: 0, height: 0, encrypted: false, url }],
    };
  }
  async downloadLinks(id: string, eps: number[], _quality: string, fileNames: string[]) {
    const drama = await fetchDrama(id);
    const byEp = new Map((drama.episodeList ?? []).map((x, idx) => [x.index ?? idx + 1, x]));
    const guardCache = new Map<string, { ok: boolean; reason?: string }>();
    const out = [];
    for (let i = 0; i < eps.length; i++) {
      const ep = eps[i]!;
      const e = byEp.get(ep);
      const url = e?.unlock === true ? (e.playUrl ?? "") : "";
      if (!url) {
        out.push({
          ep,
          url: "",
          fileName: fileNames[i] ?? "",
          ok: false,
          reason: "该集未解锁或无播放地址",
        });
        continue;
      }
      let guard = guardCache.get(url);
      if (!guard) {
        guard = await assertPublicHttpUrl(url);
        guardCache.set(url, guard);
      }
      out.push({
        ep,
        url: guard.ok ? url : "",
        fileName: fileNames[i] ?? "",
        ok: guard.ok,
        reason: guard.ok ? undefined : guard.reason,
      });
    }
    return out;
  }
  async sequel(id: string): Promise<SeriesSummary[]> {
    return findSequelsBySearch(this, id);
  }
  async releaseDates(): Promise<string | null> {
    return null;
  }
}

export const adapter: SourceAdapter = new XifanAdapter();
