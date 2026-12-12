import type { SeriesSummary } from "../types";
import { TtlCache, extractRouterData, webGet, WEB_ORIGIN } from "./web-base";

/**
 * 官网目录/榜单/题材/翻页（行为规格 docs/source-spec.md §1）。
 */

export const CATEGORIES = ["real-drama", "comic-drama", "ai-drama"] as const;
export const BOARDS = [
  "hot-drama",
  "new-drama",
  "hot-real-drama",
  "hot-comic-drama",
  "hot-ai-drama",
  "prestige-drama",
  "hot-search-drama",
] as const;

export interface GenreOption {
  slug: string;
  label: string;
}

export interface RawItem {
  series_id?: string | number;
  seriesId?: string | number;
  id?: string | number;
  series_name?: string;
  series_title?: string;
  title?: string;
  name?: string;
  series_cover?: string;
  cover?: string;
  series_intro?: string;
  description?: string;
  episode_cnt?: number;
  /** 官网榜单页 /rank/* 的集数字段 */
  episodeCount?: number;
  episode_right_text?: string;
  tags?: string[];
  statusTags?: string[];
  heatText?: string;
  primaryMetricText?: string;
  hot_score_data?: { score?: number; text?: string };
  series_episode_info?: { episode_cnt?: number; episode_total_cnt?: number; series_status?: number };
}

function numId(v: unknown): string | null {
  const s = String(v ?? "");
  return /^\d{6,}$/.test(s) ? s : null;
}

function heatOf(r: RawItem): string {
  const t = r.heatText ?? r.primaryMetricText ?? r.hot_score_data?.text ?? "";
  const m = t.match(/([\d.]+\s*[万亿]?)/);
  return m ? m[1]!.replace(/\s+/g, "") : "—";
}

/**
 * 判定红果剧集是否连载中：
 * 实测官网分类页的完结剧（episode_right_text="全71集"）series_status 也为 1，不能把 status===1 当连载；
 * 优先认 episode_right_text，其次认已更新集数小于总集数。
 */
export function isSerialFromWeb(
  rightText?: string,
  info?: { episode_cnt?: number; episode_total_cnt?: number; series_status?: number },
): boolean {
  if (rightText) {
    if (/连载|更新至/.test(rightText)) return true;
    if (/全\d+集|完结/.test(rightText)) return false;
  }
  if (
    typeof info?.episode_total_cnt === "number" &&
    typeof info?.episode_cnt === "number" &&
    info.episode_total_cnt > 0 &&
    info.episode_cnt > 0 &&
    info.episode_cnt < info.episode_total_cnt
  ) {
    return true;
  }
  return false;
}

export function normalizeItem(r: RawItem): SeriesSummary | null {
  const id = numId(r.series_id ?? r.seriesId ?? r.id);
  if (!id) return null;
  const title = r.series_name ?? r.series_title ?? r.title ?? r.name;
  if (!title) return null;
  const total =
    r.series_episode_info?.episode_total_cnt ??
    r.series_episode_info?.episode_cnt ??
    r.episode_cnt ??
    r.episodeCount ??
    extractTotalEps(r.episode_right_text) ??
    0;
  // 官网榜单页只有 episodeCount、详情相关推荐只有「共N集」：没有明确完结/连载信号时标状态未知，不硬猜完结
  const hasStatusSignal = Boolean(
    r.series_episode_info || (r.episode_right_text && /连载|更新至|全\d+集|完结/.test(r.episode_right_text)),
  );
  const serial = hasStatusSignal ? isSerialFromWeb(r.episode_right_text, r.series_episode_info) : false;
  const updated = serial
    ? extractUpdatedEps(r.episode_right_text) ?? r.series_episode_info?.episode_cnt ?? total
    : total;
  const newEps = serial && r.statusTags?.includes("新剧") ? 1 : undefined;
  return {
    id,
    source: "hongguo",
    title,
    cover: r.series_cover ?? r.cover ?? "",
    tags: (r.tags ?? []).slice(0, 4),
    status: serial ? "serial" : "fin",
    ...(hasStatusSignal ? {} : { statusUnknown: true }),
    updatedEps: updated || total,
    totalEps: total,
    heat: heatOf(r),
    newEps,
  };
}

function extractTotalEps(text?: string): number | null {
  const m = text?.match(/(?:共|全)(\d+)集/);
  return m ? Number(m[1]) : null;
}

function extractUpdatedEps(text?: string): number | null {
  const m = text?.match(/更新至(\d+)集/);
  return m ? Number(m[1]) : null;
}

const catCache = new TtlCache<{ items: SeriesSummary[]; genres: GenreOption[]; totalPages: number }>(
  120_000,
  32,
);
const rankCache = new TtlCache<{ items: SeriesSummary[]; totalPages: number }>(120_000, 32);

/** 分类目录 + 题材 + 翻页 */
export async function browseCategory(
  category: string,
  page: number,
  genre?: string,
): Promise<{ items: SeriesSummary[]; genres: GenreOption[]; totalPages: number }> {
  const realCat = CATEGORIES.includes(category as (typeof CATEGORIES)[number]) ? category : "real-drama";
  const safeGenre = genre && /^[a-z0-9-]+$/i.test(genre) ? genre : undefined;
  const url = safeGenre
    ? `${WEB_ORIGIN}/category/${realCat}/${safeGenre}?page=${page}`
    : `${WEB_ORIGIN}/category/${realCat}?page=${page}`;
  return catCache.get(url, async () => {
    const html = await webGet(url);
    const data = extractRouterData(html);
    const pageData = (data?.loaderData ?? {}) as Record<string, Record<string, unknown> | null>;
    const entry = Object.entries(pageData).find(
      ([k, v]) => k.startsWith("category") && Boolean(v?.recommendList),
    );
    const v = entry?.[1];
    if (!v) throw new Error("CATEGORY_SCHEMA");
    const items = ((v.recommendList ?? []) as RawItem[])
      .map(normalizeItem)
      .filter((x): x is SeriesSummary => x !== null);
    const genres: GenreOption[] = [];
    const seenSlugs = new Set<string>();
    for (const row of (v.selectorList ?? []) as {
      items?: { selector_item_id?: string; show_name?: string }[];
    }[]) {
      for (const it of row.items ?? []) {
        if (it.selector_item_id && it.show_name && !seenSlugs.has(it.selector_item_id)) {
          seenSlugs.add(it.selector_item_id);
          genres.push({ slug: it.selector_item_id, label: it.show_name });
        }
      }
    }
    const pagination = v.pagination as { totalPages?: number | string } | undefined;
    const rawTotal = Number(pagination?.totalPages);
    const totalPages = Number.isFinite(rawTotal) && rawTotal >= 1 ? Math.floor(rawTotal) : 1;
    return { items, genres, totalPages };
  });
}

/** 榜单 */
export async function browseBoard(
  board: string,
  page: number,
): Promise<{ items: SeriesSummary[]; totalPages: number }> {
  const realBoard = BOARDS.includes(board as (typeof BOARDS)[number]) ? board : "hot-drama";
  const url = `${WEB_ORIGIN}/rank/${realBoard}?page=${page}`;
  return rankCache.get(url, async () => {
    const html = await webGet(url);
    const data = extractRouterData(html);
    const pageData = (data?.loaderData ?? {}) as Record<string, Record<string, unknown> | null>;
    const entry = Object.entries(pageData).find(
      ([k, v]) => k.startsWith("rank_") && Boolean((v?.content as { rankList?: unknown } | undefined)?.rankList),
    );
    const content = entry?.[1]?.content as { rankList?: RawItem[]; pagination?: { totalPages?: number | string } } | undefined;
    if (!content) throw new Error("RANK_SCHEMA");
    const items = (content.rankList ?? [])
      .map(normalizeItem)
      .filter((x): x is SeriesSummary => x !== null);
    const rawTotal = Number(content.pagination?.totalPages);
    const totalPages = Number.isFinite(rawTotal) && rawTotal >= 1 ? Math.floor(rawTotal) : 1;
    return { items, totalPages };
  });
}

/** 目录统一入口：命中榜单代号或 rank-* 前缀走榜单页，其余走分类页 */
export async function catalog(opts: {
  category: string;
  page: number;
  genre?: string;
}): Promise<{ items: SeriesSummary[]; hasMore: boolean; totalPages: number; genres?: GenreOption[] }> {
  const asBoard = opts.category.startsWith("rank-") ? opts.category.replace(/^rank-/, "hot-") : opts.category;
  if (
    BOARDS.includes(opts.category as (typeof BOARDS)[number]) ||
    opts.category.startsWith("hot-") ||
    opts.category.startsWith("rank-")
  ) {
    const r = await browseBoard(asBoard, opts.page);
    return {
      items: r.items,
      hasMore: r.items.length > 0 && opts.page < r.totalPages,
      totalPages: r.totalPages,
    };
  }
  const r = await browseCategory(opts.category, opts.page, opts.genre);
  return {
    items: r.items,
    hasMore: r.items.length > 0 && opts.page < r.totalPages,
    totalPages: r.totalPages,
    genres: r.genres,
  };
}
