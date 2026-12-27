import type {
  CatalogResult,
  ChannelDef,
  DownloadItem,
  PlayLinkResult,
  SearchGroup,
  SeriesDetail,
  SeriesSummary,
  SourceId,
} from "./types";

export interface PlayLinkOptions {
  refresh?: boolean;
  /** 可选的请求级计时器。仅使用固定阶段名，不记录地址和用户信息。 */
  measure?: <T>(stage: "episodes" | "sdk" | "web" | "fallback", run: () => Promise<T>) => Promise<T>;
}

/**
 * 取源层统一接口。两个实现：
 *  - fixtures（固定数据模式：MINGDRAMA_FIXED_DATA=1，自动化测试用，不访问网络）
 *  - hongguo 等真实实现（行为规格见 docs/source-spec.md）
 */
export interface SourceAdapter {
  id: SourceId;
  label: string;
  /** 来源官网页（design.md §5.3「打开来源页面」= 新标签页打开官网；无则不出该入口） */
  site?: string;
  catalog(opts: {
    category: string;
    genre?: string;
    page: number;
    sort: "hot" | "new";
  }): Promise<CatalogResult>;
  /** 一级频道（如红果：真人/漫剧/AI/榜单）；不实现或返回空时直接显示「题材」行 */
  channels?(): ChannelDef[];
  /** 扁平来源（无频道层）的「题材」可选项（同时作为 catalog 的 category 入参）；不足 2 项时页面不显示该行 */
  categories(): string[];
  /** 支持的排序；不足 2 项时页面不显示排序 */
  sorts(): ("hot" | "new")[];
  search(q: string): Promise<SearchGroup>;
  detail(id: string): Promise<SeriesDetail>;
  playLink(
    id: string,
    ep: number,
    quality: string,
    userId: string,
    opts?: PlayLinkOptions,
  ): Promise<PlayLinkResult>;
  downloadLinks(id: string, eps: number[], quality: string, fileNames: string[]): Promise<DownloadItem[]>;
  sequel(id: string): Promise<SeriesSummary[]>;
  /** 上新公开日期（YYYY-MM-DD → 剧集 id 列表） */
  releaseDates(id: string): Promise<string | null>;
  /**
   * 可选：用户正打开这部剧的详情页，稍后多半会点播。取源层可以趁机把点播要用的东西先备好。
   * 不等待、不算失败；没实现的来源什么都不做。
   */
  prefetchPlay?(id: string): void;
}
