import type { SourceAdapter } from "./adapter";
import type {
  CatalogResult,
  PlayLinkResult,
  PublicData,
  SearchGroup,
  SeriesDetail,
  SeriesSummary,
} from "./types";
import { assertPublicHttpUrl } from "@/lib/media-guard";
import { findSequelsBySearch } from "./sequel";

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
  available() {
    return this.cfg.enabled;
  }
  categories() {
    return [];
  }
  sorts() {
    return [];
  }
  private async api<T>(params: string): Promise<T> {
    const sep = this.cfg.api.includes("?") ? "&" : "?";
    const res = await fetch(`${this.cfg.api}${sep}${params}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`CMS_HTTP_${res.status}`);
    return (await res.json()) as T;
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
    const r = await this.api<CmsDetailResp>(`ac=detail&ids=${id}`);
    const v = r.list?.[0];
    if (!v) throw new Error("CMS_NOT_FOUND");
    // vod_play_url 形如 "名称1$地址1#名称2$地址2"
    const epsRaw = (v.vod_play_url ?? "").split("#").filter(Boolean);
    const episodes = epsRaw.map((seg, i) => {
      const [name, url] = seg.split("$");
      return { ep: i + 1, title: name || `第 ${i + 1} 集`, locked: !url };
    });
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
  async publicData(): Promise<PublicData> {
    return { score: null, scoreCount: "", likes: "", firstPublicDate: null };
  }
  async playLink(id: string, ep: number, quality: string): Promise<PlayLinkResult> {
    const r = await this.api<CmsDetailResp>(`ac=detail&ids=${id}`);
    const v = r.list?.[0];
    const seg = (v?.vod_play_url ?? "").split("#")[ep - 1];
    const url = seg?.split("$")[1] ?? "";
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
  async downloadLinks(id: string, eps: number[], quality: string, fileNames: string[]) {
    const out: { ep: number; url: string; fileName: string; ok: boolean; reason?: string }[] = [];
    for (let i = 0; i < eps.length; i++) {
      const link = await this.playLink(id, eps[i]!, quality);
      out.push({
        ep: eps[i]!,
        url: link.url,
        fileName: fileNames[i] ?? `第${eps[i]}集.mp4`,
        ok: !link.unplayable,
        reason: link.unplayableReason,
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
