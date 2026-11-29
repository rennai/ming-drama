import type { SeriesSummary } from "../types";
import { TtlCache, webGet, WEB_ORIGIN } from "./web-base";
import { normalizeItem, type RawItem } from "./catalog";

/**
 * 官网搜索（行为规格 docs/source-spec.md §2）。
 * 429=频繁、5xx=暂不可用、超时=timeout；空响应视为风控（EMPTY_RESPONSE）。
 */
export class HongguoSearchError extends Error {
  constructor(
    public kind: "timeout" | "upstream" | "format" | "input" | "empty",
    message: string,
  ) {
    super(message);
  }
}

interface SearchResp {
  searchList?: (RawItem & { video_data?: RawItem })[];
  totalCount?: number;
  pageNum?: number;
  code?: unknown;
}

const searchCache = new TtlCache<SeriesSummary[]>(60_000, 30);

export async function searchWeb(keyword: string, page = 1): Promise<SeriesSummary[]> {
  const kw = keyword.normalize("NFKC").trim();
  if (!kw || kw.length > 200) throw new HongguoSearchError("input", "关键词不合法");
  if (page < 1 || page > 50) throw new HongguoSearchError("input", "页码不合法");
  const url = `${WEB_ORIGIN}/api/search/result?aid=8662&query=${encodeURIComponent(kw)}&page=${page}`;
  return searchCache.get(`${kw}|${page}`, async () => {
    let attempt = 0;
    for (;;) {
      try {
        const text = await webGet(url, {
          accept: "application/json, text/plain, */*",
          timeoutMs: 10_000,
        });
        if (!text.trim()) throw new HongguoSearchError("empty", "空响应(疑似风控)");
        if (text.trimStart().startsWith("<")) throw new HongguoSearchError("format", "返回了网页而非 JSON");
        const data = JSON.parse(text) as SearchResp;
        if (typeof data.code === "string") throw new HongguoSearchError("upstream", `code=${data.code}`);
        const list = data.searchList ?? [];
        return list
          .map((entry) => normalizeItem(entry.video_data ?? entry))
          .filter((x): x is SeriesSummary => x !== null);
      } catch (e) {
        if (e instanceof HongguoSearchError) {
          // 仅超时类重试一次
          if (e.kind === "timeout" && attempt < 1) {
            attempt++;
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            continue;
          }
          throw e;
        }
        const msg = e instanceof Error ? e.message : String(e);
        if (/abort/i.test(msg) && attempt < 1) {
          attempt++;
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        if (/WEB_HTTP_429/.test(msg)) throw new HongguoSearchError("upstream", "搜索过于频繁");
        if (/WEB_HTTP_5/.test(msg)) throw new HongguoSearchError("upstream", "搜索暂不可用");
        throw new HongguoSearchError("upstream", msg);
      }
    }
  });
}
