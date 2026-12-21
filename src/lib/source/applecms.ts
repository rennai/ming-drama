import type { SourceAdapter } from "./adapter";
import type {
  CatalogResult,
  PlayLinkResult,
  SearchGroup,
  SeriesDetail,
  SeriesSummary,
} from "./types";
import { assertPublicHttpUrl } from "@/lib/media-guard";
import { readResponseBytesWithLimit, safePublicFetch } from "@/lib/safe-fetch";
import { findSequelsBySearch } from "./sequel";

const MAX_CMS_RESPONSE_BYTES = 4 * 1024 * 1024;

/** 解析苹果 CMS vod_play_url：先按 $$$ 拆多源（优先含 .mp4 的组），再按 # 拆集，按首个 $ 拆名称与地址 */
export function parseVodPlayUrl(raw: string): Array<{ name: string; url: string }> {
  const groups = (raw ?? "")
    .split("$$$")
    .map((g) => g.trim())
    .filter(Boolean);
  if (!groups.length) return [];
  const chosen = groups.find((g) => /\.mp4(?:\?|$|#)/i.test(g)) ?? groups[0]!;
  return chosen
    .split("#")
    .filter(Boolean)
    .map((seg, i) => {
      const idx = seg.indexOf("$");
      if (idx < 0) {
        const maybeUrl = /^https?:\/\//i.test(seg) ? seg.trim() : "";
        return { name: `第 ${i + 1} 集`, url: maybeUrl };
      }
      return {
        name: seg.slice(0, idx).trim() || `第 ${i + 1} 集`,
        url: seg.slice(idx + 1).trim(),
      };
    });
}

/**
 * 苹果 CMS 自定义源（design.md §5.11 自定义源管理；来源接口为公开标准）。
 * 标准接口：{api}?ac=list（wd 关键词/pg 页码）与 {api}?ac=detail&ids=…（详情+播放地址）。
 */

export interface AppleCmsConfig {
  id: string;
  name: string;
  api: string;
  enabled: boolean;
}

interface CmsListResp {
  page?: number;
  pagecount?: number;
  list?: { vod_id: number; vod_name: string; vod_pic: string; vod_remarks?: string; type_name?: string }[];
}

interface CmsDetailResp {
  list?: {
    vod_id: number;
    vod_name: string;
    vod_pic: string;
    vod_content?: string;
    vod_play_url?: string;
  }[];
}

class AppleCmsAdapter implements SourceAdapter {
  id: string;
  label: string;
  site: string;
  constructor(private cfg: AppleCmsConfig) {
    this.id = `custom:${cfg.id}`;
    this.label = cfg.name;
    try {
      this.site = new URL(cfg.api).origin;
    } catch {
      this.site = "";
    }
  }
  categories() {
    return [];
  }
  sorts() {
    return [];
  }
  private async api<T>(params: string): Promise<T> {
    const sep = this.cfg.api.includes("?") ? "&" : "?";
    const signal = AbortSignal.timeout(8000);
    const res = await safePublicFetch(`${this.cfg.api}${sep}${params}`, {
      signal,
      maxRedirects: 5,
    });
    if (!res.ok) throw new Error(`CMS_HTTP_${res.status}`);
    const buf = await readResponseBytesWithLimit(res, MAX_CMS_RESPONSE_BYTES, signal);
    return JSON.parse(buf.toString("utf8")) as T;
  }
  async catalog(opts: { category: string; page: number }): Promise<CatalogResult> {
    const r = await this.api<CmsListResp>(`ac=list&pg=${opts.page}`);
    const items: SeriesSummary[] = (r.list ?? []).map((v) => ({
      id: String(v.vod_id),
      source: this.id,
      title: v.vod_name,
      cover: v.vod_pic ?? "",
      tags: v.type_name ? [v.type_name] : [],
      status: /连载|更新/.test(v.vod_remarks ?? "") ? "serial" : "fin",
      updatedEps: 0,
      totalEps: 0,
      heat: v.vod_remarks ?? "",
    }));
    const rawPages = Number(r.pagecount);
    const totalPages = Number.isFinite(rawPages) && rawPages >= 1 ? Math.floor(rawPages) : 1;
    return {
      items,
      page: opts.page,
      hasMore: items.length > 0 && opts.page < totalPages,
      totalPages,
      source: this.id,
    };
  }
  async search(q: string): Promise<SearchGroup> {
    const r = await this.api<CmsListResp>(`ac=list&wd=${encodeURIComponent(q)}`);
    const items: SeriesSummary[] = (r.list ?? []).map((v) => ({
      id: String(v.vod_id),
      source: this.id,
      title: v.vod_name,
      cover: v.vod_pic ?? "",
      tags: v.type_name ? [v.type_name] : [],
      status: "fin",
      updatedEps: 0,
      totalEps: 0,
      heat: "",
    }));
    return { source: this.id, sourceLabel: this.label, items, hasMore: false };
  }
  async detail(id: string): Promise<SeriesDetail> {
    const r = await this.api<CmsDetailResp>(`ac=detail&ids=${encodeURIComponent(id)}`);
    const v = r.list?.[0];
    if (!v) throw new Error("CMS_NOT_FOUND");
    const parsed = parseVodPlayUrl(v.vod_play_url ?? "");
    const episodes = parsed.map((seg, i) => ({
      ep: i + 1,
      title: seg.name,
      locked: !seg.url,
    }));
    return {
      summary: {
        id: String(v.vod_id),
        source: this.id,
        title: v.vod_name,
        cover: v.vod_pic ?? "",
        tags: [],
        status: "fin",
        updatedEps: episodes.length,
        totalEps: episodes.length,
        heat: "",
      },
      desc: v.vod_content ?? "",
      episodes,
      publicData: {
        score: null,
        scoreCount: "",
        likes: "",
        firstPublicDate: null,
      },
    };
  }
  async playLink(id: string, ep: number, quality: string): Promise<PlayLinkResult> {
    const r = await this.api<CmsDetailResp>(`ac=detail&ids=${encodeURIComponent(id)}`);
    const v = r.list?.[0];
    const url = parseVodPlayUrl(v?.vod_play_url ?? "")[ep - 1]?.url ?? "";
    if (!url) {
      return { url: "", quality, codec: "", variants: [], unplayable: true, unplayableReason: "该集无播放地址" };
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
    const r = await this.api<CmsDetailResp>(`ac=detail&ids=${encodeURIComponent(id)}`);
    const parsed = parseVodPlayUrl(r.list?.[0]?.vod_play_url ?? "");
    const guardCache = new Map<string, { ok: boolean; reason?: string }>();
    const out: { ep: number; url: string; fileName: string; ok: boolean; reason?: string }[] = [];
    for (let i = 0; i < eps.length; i++) {
      const ep = eps[i]!;
      const url = parsed[ep - 1]?.url ?? "";
      const fileName = fileNames[i] ?? `第${ep}集.mp4`;
      if (!url) {
        out.push({ ep, url: "", fileName, ok: false, reason: "该集无播放地址" });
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
        fileName,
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

export function makeAdapter(cfg: AppleCmsConfig): SourceAdapter {
  return new AppleCmsAdapter(cfg);
}
