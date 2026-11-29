/** 领域类型：取源层（固定数据/真实上游共用同一规范化形状） */

export type SourceId = "hongguo" | "xifan" | "hema" | "overseas" | string;

export interface SeriesSummary {
  id: string;
  source: SourceId;
  title: string;
  cover: string;
  tags: string[];
  /** fin=完结 serial=连载中 */
  status: "fin" | "serial";
  /** 上游未提供完结/连载状态（如红果榜单页只有总集数），卡片仅展示集数不猜状态 */
  statusUnknown?: boolean;
  updatedEps: number;
  totalEps: number;
  /** 热度展示文案，如 "9200万" */
  heat: string;
  /** 新增集数红点（历史/卡片用） */
  newEps?: number;
  /** 独播标记 */
  solo?: boolean;
}

export interface FilterOption {
  /** 传给 /api/catalog 的值（空串表示「全部」） */
  id: string;
  /** 页面展示文案 */
  label: string;
}

export interface ChannelDef {
  /** 频道代号，如 real-drama / comic-drama / ai-drama / rank */
  id: string;
  label: string;
  /** 第二行筛选标题（缺省为「题材」，榜单频道为「榜单」） */
  subLabel?: string;
  /** 静态二级选项（如榜单频道下的具体榜单）；缺省表示由 catalog() 动态返回 genres */
  subOptions?: FilterOption[];
}

export interface CatalogResult {
  items: SeriesSummary[];
  page: number;
  hasMore: boolean;
  /** 上游明确提供的总页数（无此信息的来源如西饭省略，前端退化为按 hasMore 推算） */
  totalPages?: number;
  source: SourceId;
  /** 当前频道动态支持的题材选项（如红果官网 selectorList） */
  genres?: FilterOption[];
  /** 上游获取失败降级标记（/api/catalog 捕获上游异常时下发） */
  failed?: boolean;
  /** 上游失败原因说明 */
  message?: string;
}

export interface PublicData {
  /** 评分，如 8.6；null=无评分 */
  score: number | null;
  scoreCount: string;
  likes: string;
  /** 首次公开日期 YYYY-MM-DD */
  firstPublicDate: string | null;
}

export interface EpisodeDetail {
  ep: number;
  title: string;
  /** 未更新/不可播放（锁定集） */
  locked: boolean;
  /** 锁定原因（选集点击提示用）；缺省=未更新 */
  lockedReason?: string;
}

export interface SeriesDetail {
  summary: SeriesSummary;
  desc: string;
  episodes: EpisodeDetail[];
  publicData: PublicData;
  /** 该剧在公开数据里的首次公开日期（上新日历用） */
}

export interface QualityVariant {
  quality: "360P" | "480P" | "540P" | "720P" | "1080P";
  /** 编码：h264 / hevc / bytevc2 */
  codec: "h264" | "hevc" | "bytevc2";
  width: number;
  height: number;
  /** 媒体字节是加密的（CENC）。带 key 的加密档由浏览器解密后播放（行为规格 §13） */
  encrypted: boolean;
  /** 加密档的内容密钥（16 字节的十六进制）；有它才可在浏览器播放 */
  key?: string;
  /** 同一条流的备用地址（另一组 CDN 主机）：取流时主地址慢就改用它 */
  backupUrl?: string;
  url: string;
  /** 字节大小（若上游给出） */
  size?: number;
}

/** 浏览器能用的档位：不是 ByteVC2，且要么明文、要么带内容密钥 */
export const isPlayableVariant = (v: QualityVariant): boolean =>
  v.codec !== "bytevc2" && (!v.encrypted || Boolean(v.key));

export interface PlayLinkResult {
  /** 浏览器可直接使用的播放地址（CDN 直链；服务器零流量） */
  url: string;
  quality: string;
  codec: string;
  /** 所有可选档位（清晰度面板展示用） */
  variants: QualityVariant[];
  /** 官方兜底单流（登录态官网接口）等提示 */
  fallbackUsed?: boolean;
  /** 无法在浏览器播放（ByteVC2 独占） */
  unplayable?: boolean;
  unplayableReason?: string;
}

/** 取源层给出的一集下载地址。带 key 的加密档由浏览器取流、在本机解密后再保存（行为规格 §13.5） */
export interface DownloadItem {
  ep: number;
  url: string;
  fileName: string;
  ok: boolean;
  reason?: string;
  /** 媒体字节是加密的 */
  encrypted?: boolean;
  /** 加密档的内容密钥（16 字节的十六进制）；有它才可在浏览器保存 */
  key?: string;
  /** 同一条流的备用地址：取流时主地址慢就改用它 */
  backupUrl?: string;
}

export interface SearchGroup {
  source: SourceId;
  sourceLabel: string;
  items: SeriesSummary[];
  /** 该源是否还有更多（加载更多） */
  hasMore: boolean;
  /** 该源失败/风控（逐源上屏时标注） */
  failed?: boolean;
}

export interface CalendarDay {
  day: string;
  seriesIds: string[];
}

export interface CalendarData {
  month: string;
  days: CalendarDay[];
  stats: { newCount: number; favCount: number; finishedCount: number };
}
