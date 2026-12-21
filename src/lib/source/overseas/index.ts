import type { SourceAdapter } from "../adapter";
import type {
  CatalogResult,
  PlayLinkResult,
  SearchGroup,
  SeriesDetail,
  SeriesSummary,
} from "../types";
import { assertPublicHttpUrl } from "@/lib/media-guard";
import { findSequelsBySearch } from "../sequel";
import { TtlCache } from "../ttl-cache";

/**
 * 海外源 ReelShort（行为规格 docs/source-spec.md §10；design.md §5.3「海外源」单一入口）。
 * host www.reelshort.com；数据取 __NEXT_DATA__；锁定字段 locked/is_locked/isCharge。
 */

const HOST = "https://www.reelshort.com";
/** 首页书架列表服务端切片分页大小，避免单次向浏览器返回 100 张封面造成加载与渲染卡顿 */
const PAGE_SIZE = 30;

interface NextDataShape {
  props?: { pageProps?: Record<string, unknown> };
}

export function extractNextData(html: string): NextDataShape | null {
  const m = /<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) return null;
  try {
    return JSON.parse(m[1]!.trim()) as NextDataShape;
  } catch {
    return null;
  }
}

interface RsItem {
  bookId?: string | number;
  bookName?: string;
  cover?: string;
  coverWap?: string;
  totalChapter?: number;
  lock?: boolean;
  is_locked?: boolean;
  isCharge?: string;
}

function norm(d: RsItem): SeriesSummary {
  return {
    id: String(d.bookId ?? ""),
    source: "reelshort",
    title: d.bookName ?? "",
    cover: d.cover ?? d.coverWap ?? "",
    tags: [],
    status: "fin",
    updatedEps: d.totalChapter ?? 0,
    totalEps: d.totalChapter ?? 0,
    heat: "",
  };
}

class ReelshortAdapter implements SourceAdapter {
  id = "reelshort";
  label = "海外源";
  site = "https://www.reelshort.com";
  /** 缓存每部剧的 chapterId 列表（按集号 1-based 索引），避免取链把集号误当 chapterId；TTL+LRU 防无限增长 */
  private chapterMap = new TtlCache<(string | number)[]>(30 * 60_000, 128);
  /** 首页书架列表缓存（3min 新鲜 / 20min SWR）：翻页切片直接复用同一份数据 */
  private shelfCache = new TtlCache<SeriesSummary[]>(20 * 60_000, 4, 3 * 60_000);
  categories() {
    return [];
  }
  sorts() {
    return [];
  }
  private async page(path: string): Promise<NextDataShape | null> {
    const res = await fetch(`${HOST}${path}`, {
      signal: AbortSignal.timeout(8000),
      headers: { "user-agent": "Mozilla/5.0", referer: `${HOST}/` },
    });
    if (!res.ok) throw new Error(`RS_HTTP_${res.status}`);
    return extractNextData(await res.text());
  }
  async catalog(opts: { category: string; page: number }): Promise<CatalogResult> {
    const all = await this.shelfCache.get(
      "shelf",
      async () => {
        const data = await this.page("/");
        const pp = (data?.props?.pageProps ?? {}) as { webInfo?: { bookShelfList?: RsItem[] } };
        return (pp.webInfo?.bookShelfList ?? []).slice(0, 100).map(norm).filter((s) => s.title);
      },
      { shouldCache: (list) => list.length > 0 },
    );
    const page = Math.max(1, opts.page);
    const totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
    const start = (page - 1) * PAGE_SIZE;
    const items = all.slice(start, start + PAGE_SIZE);
    return { items, page, hasMore: start + PAGE_SIZE < all.length, totalPages, source: this.id };
  }
  async search(q: string): Promise<SearchGroup> {
    const data = await this.page(`/search?keywords=${encodeURIComponent(q)}`);
    const pp = (data?.props?.pageProps ?? {}) as { searchList?: RsItem[]; dataList?: RsItem[] };
    const items = (pp.searchList ?? pp.dataList ?? []).map(norm).filter((s) => s.title);
    return { source: this.id, sourceLabel: this.label, items, hasMore: false };
  }
  async detail(id: string): Promise<SeriesDetail> {
    const data = await this.page(`/movie/x-${encodeURIComponent(id)}`);
    const pp = (data?.props?.pageProps ?? {}) as {
      drama?: { bookInfo?: RsItem; chapterList?: { chapterId?: number; number?: number; isLock?: boolean }[] };
    };
    const info = pp.drama?.bookInfo;
    if (!info?.bookId) throw new Error("RS_NOT_FOUND");
    const chapters = pp.drama?.chapterList ?? [];
    if (chapters.length > 0) {
      this.chapterMap.set(
        id,
        chapters.map((c, i) => c.chapterId ?? c.number ?? i + 1),
      );
    }
    return {
      summary: norm(info),
      desc: "",
      episodes: chapters.map((c, i) => ({
        ep: i + 1,
        title: `第 ${i + 1} 集`,
        locked: Boolean(c.isLock),
      })),
      publicData: { score: null, scoreCount: "", likes: "", firstPublicDate: null },
    };
  }
  async playLink(id: string, ep: number, quality: string): Promise<PlayLinkResult> {
    if (!this.chapterMap.peek(id)) {
      await this.detail(id).catch(() => null);
    }
    const chapterId = this.chapterMap.peek(id)?.[ep - 1] ?? ep;
    // 取链页：/episodes/episode-{n}-x-{bookId}-{chapterId}?play_time=1
    const data = await this.page(
      `/episodes/episode-${ep}-x-${encodeURIComponent(id)}-${encodeURIComponent(String(chapterId))}?play_time=1`,
    ).catch(() => null);
    const pp = (data?.props?.pageProps ?? {}) as {
      episode?: { videoUrl?: string; locked?: boolean; is_lock?: boolean; isCharge?: string };
    };
    const e = pp.episode;
    const locked = Boolean(e?.locked ?? e?.is_lock ?? (e?.isCharge && e.isCharge !== "0"));
    const url = e?.videoUrl ?? "";
    if (locked || !url) {
      return { url: "", quality, codec: "", variants: [], unplayable: true, unplayableReason: "该集锁定或无播放地址" };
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
  async downloadLinks(id: string, eps: number[], quality: string, fileNames: string[]) {
    if (!this.chapterMap.peek(id)) {
      await this.detail(id).catch(() => null);
    }
    const out = new Array<{ ep: number; url: string; fileName: string; ok: boolean; reason?: string }>(eps.length);
    let cursor = 0;
    const workers = Math.min(4, eps.length);
    await Promise.all(
      Array.from({ length: workers }, async () => {
        while (cursor < eps.length) {
          const i = cursor++;
          const ep = eps[i]!;
          const link = await this.playLink(id, ep, quality);
          out[i] = {
            ep,
            url: link.url,
            fileName: fileNames[i] ?? "",
            ok: !link.unplayable,
            reason: link.unplayableReason,
          };
        }
      }),
    );
    return out;
  }
  async sequel(id: string): Promise<SeriesSummary[]> {
    return findSequelsBySearch(this, id);
  }
  async releaseDates(): Promise<string | null> {
    return null;
  }
}

export const adapter: SourceAdapter = new ReelshortAdapter();
