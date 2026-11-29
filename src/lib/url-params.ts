/**
 * 找剧页 / 搜索页 URL 查询参数的归一化（0001 计划 §2.2 / §2.3）：
 *  - 读取：URL → 页面状态（含旧参 cat 兼容）
 *  - 写出：页面状态 → 精简查询串（默认值省略，保持地址干净）
 */

export const BROWSE_ST_OPTIONS = ["全部", "完结", "连载"] as const;
export type BrowseSt = (typeof BROWSE_ST_OPTIONS)[number];

export interface BrowseParams {
  source: string;
  channel: string;
  genre: string;
  /** 扁平来源（无频道层）当前题材 */
  flatCat: string;
  st: BrowseSt;
  sort: "hot" | "new";
  page: number;
}

/** 频道别名旧参（?cat=漫剧 等）→ 频道 id */
const CAT_CHANNEL_ALIAS: Record<string, string> = {
  漫剧: "comic-drama",
  "comic-drama": "comic-drama",
  AI: "ai-drama",
  "ai-drama": "ai-drama",
  真人: "real-drama",
  "real-drama": "real-drama",
};

/** URL → 找剧页状态。非法值一律回落默认，不抛错。 */
export function parseBrowseParams(sp: URLSearchParams): BrowseParams {
  const source = sp.get("source") || "hongguo";
  let channel = sp.get("channel") ?? "";
  let genre = sp.get("genre") ?? "";
  let flatCat = sp.get("genre") ?? "";
  const legacyCat = !channel && !sp.get("genre") ? (sp.get("cat") ?? "") : "";
  if (legacyCat) {
    const alias = CAT_CHANNEL_ALIAS[legacyCat];
    if (alias) {
      channel = alias;
      genre = "";
      flatCat = "";
    } else {
      genre = legacyCat;
      flatCat = legacyCat;
    }
  }
  const rawSt = sp.get("st") ?? "";
  const st: BrowseSt = (BROWSE_ST_OPTIONS as readonly string[]).includes(rawSt)
    ? (rawSt as BrowseSt)
    : "全部";
  const rawSort = sp.get("sort");
  const sort = rawSort === "new" ? "new" : "hot";
  const rawPage = Number(sp.get("page"));
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  return { source, channel, genre, flatCat, st, sort, page };
}

/** 找剧页状态 → 精简查询串（默认值省略：source=hongguo / st=全部 / sort=hot / page=1 不写）。 */
export function buildBrowseQuery(
  p: Pick<BrowseParams, "source" | "channel" | "genre" | "st" | "sort" | "page">,
): string {
  const sp = new URLSearchParams();
  if (p.source && p.source !== "hongguo") sp.set("source", p.source);
  if (p.channel) sp.set("channel", p.channel);
  if (p.genre) sp.set("genre", p.genre);
  if (p.st !== "全部") sp.set("st", p.st);
  if (p.sort !== "hot") sp.set("sort", p.sort);
  if (p.page > 1) sp.set("page", String(p.page));
  const s = sp.toString();
  return s ? `?${s}` : "";
}

/** URL → 搜索初始词（未带 q 或纯空白时为空串）。 */
export function parseSearchQ(sp: URLSearchParams): string {
  return (sp.get("q") ?? "").trim();
}

/** 搜索词 → 查询串（空词返回空串，即地址栏移除 ?q）。 */
export function buildSearchQuery(q: string): string {
  const t = q.trim();
  return t ? `?q=${encodeURIComponent(t)}` : "";
}
