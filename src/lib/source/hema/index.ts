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

/**
 * 河马来源（行为规格 docs/source-spec.md §10.2）。
 * host www.kuaikaw.cn；页面数据在 __NEXT_DATA__ 的 props.pageProps；搜索 POST /seo/video/6007（retCode===0）。
 */

const HOST = "https://www.kuaikaw.cn";
const HEADERS = { "user-agent": "Mozilla/5.0", pname: "www.kuaikaw.cn", referer: `${HOST}/` };

/** [分类名, 列表页地址里的分类 id（多个用 - 连接，0=全部）] */
const CATEGORIES: [string, string][] = [
  ["全部", "0"], ["青春", "1170"], ["女帝", "1165"], ["民国", "839"], ["萌宝", "589-1175"], ["超能", "442"],
  ["甜宠", "462"], ["种田", "1705-1712"], ["豪门恩怨", "585"], ["求生", "1162"], ["2D漫", "1646-1650"], ["乡村", "1701-1715"],
  ["反派", "1166"], ["寻亲", "1125"], ["读心术", "1144-1172"], ["律政", "1427"], ["灵异", "1713"], ["宫女", "1700"],
  ["职场商战", "943"], ["古装仙侠", "1102"], ["权谋", "840-1101"], ["追夫火葬场", "1716"], ["青梅竹马", "1185"], ["仿真人动态漫", "1696-1697"],
  ["神话", "1094"], ["女高手下山", "1297"], ["竞赛", "1160"], ["欢喜冤家", "717"], ["年代剧", "716-722"], ["赘婿", "1710"],
  ["偷听心声", "1707"], ["废柴", "1711"], ["喜剧", "917"], ["公主", "1698"], ["古穿今", "1179"], ["末世", "1702-1714"],
  ["亲情剧", "835"], ["致富", "918-1149"], ["奇幻脑洞", "721"], ["战神", "1153-1173"], ["强者回归", "476"], ["系统", "1159-1706"],
  ["励志", "1076-1100"], ["现代奇幻", "715"], ["复仇", "416-1708"], ["毒士", "1174"], ["追妻火葬场", "1293"], ["马甲", "719"],
  ["王妃", "1148"], ["亲情", "837"], ["小人物", "472"], ["无敌", "1074"], ["职场", "1156"], ["弃少", "1167"],
  ["世情", "1292"], ["功夫", "1154"], ["破镜重圆", "1183"], ["皇后", "1699"], ["悬疑", "445-470"], ["古装", "444"],
  ["小说漫", "1694-1695"], ["玄学", "1298"], ["玄幻仙侠", "720"], ["轻松", "1155-1169"], ["包租公", "1181"], ["庶女", "1301"],
  ["戏曲歌舞", "1098"], ["逆袭", "417-464"], ["民国剧", "590"], ["迪化", "1176"], ["战争", "1099"], ["替身", "1157-1168"],
  ["原配", "1302"], ["神眼", "1171"], ["漫剧", "1115-1589"], ["长生", "1073"], ["神医", "438"], ["暗恋", "1184"],
  ["换亲", "1296"], ["女性成长", "463"], ["抗战谍战", "1093"], ["电视剧", "1092-1097"], ["穿越时空", "718"], ["修仙", "1124"],
  ["闪婚", "713"], ["高手下山", "474"], ["真假千金", "1182"], ["中年婚恋", "1239"], ["都市", "1129"], ["空间", "1303"],
  ["体育", "1128"], ["嫡女", "1300"], ["错认", "1150"], ["鉴宝", "1158"], ["厨神", "1164"], ["家庭", "714-1126"],
  ["家庭主妇", "1146"], ["女总裁", "1163"], ["虐渣", "1152"], ["神豪", "475"], ["科幻", "1130"], ["今古连通", "1284"],
  ["电影", "1091-1096"], ["3D漫", "1648-1652"], ["古代言情", "468"], ["校园", "1703"], ["现实", "441-469"], ["重生", "439-465"],
  ["师生情", "1161"], ["千金", "1299"], ["穿越", "916"], ["沙雕漫", "1647-1651"], ["总裁", "1147"], ["婚姻", "1127-1709"],
  ["家国情仇", "915"], ["虐恋", "466"], ["中年", "1304"], ["情感流", "1294"], ["综艺", "1642-1643"], ["传承觉醒", "473"],
  ["功夫武打", "1095"], ["团宠", "1151"], ["娱乐圈", "1704"], ["情感", "838"], ["现代言情", "1145"], ["后悔流", "1295"],
];
const DEFAULT_CATEGORY = CATEGORIES[0]!;

interface NextDataShape {
  props?: { pageProps?: Record<string, unknown> | null };
}

function extractNextData(html: string): NextDataShape | null {
  // 框架脚本里也出现「__NEXT_DATA__ type=…」这个字样，所以按完整的脚本标签来取，不按字样定位
  const m = /<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) return null;
  try {
    return JSON.parse(m[1]!.trim()) as NextDataShape;
  } catch {
    return null;
  }
}

async function pageProps(path: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${HOST}${path}`, { signal: AbortSignal.timeout(8000), headers: HEADERS });
  if (!res.ok) throw new Error(`HEMA_HTTP_${res.status}`);
  return (extractNextData(await res.text())?.props?.pageProps ?? {}) as Record<string, unknown>;
}

interface HmItem {
  bookId?: string | number;
  bookName?: string;
  coverWap?: string;
  introduction?: string;
  bookTypeThree?: { name?: string }[];
  totalChapterNum?: number;
  /** 热度文案，如 7.89万 */
  followCount?: string;
  statusDesc?: string;
}

interface HmChapter {
  chapterIndex?: number;
  chapterName?: string;
  /** "0"=免费 "1"=付费 */
  isCharge?: string;
  /** 付费集没有 */
  chapterVideoVo?: { mp4?: string; mp4720p?: string } | null;
}

function norm(d: HmItem | undefined): SeriesSummary | null {
  const id = String(d?.bookId ?? "");
  const title = d?.bookName ?? "";
  if (!d || !id || !title) return null;
  const total = d.totalChapterNum ?? 0;
  const serial = /连载|更新/.test(d.statusDesc ?? "");
  return {
    id,
    source: "hema",
    title,
    cover: d.coverWap ?? "",
    tags: (d.bookTypeThree ?? []).map((t) => t.name ?? "").filter(Boolean).slice(0, 4),
    status: serial ? "serial" : "fin",
    updatedEps: total,
    totalEps: serial ? 0 : total,
    heat: d.followCount ?? "",
  };
}

const EMPTY_PUBLIC: PublicData = { score: null, scoreCount: "", likes: "", firstPublicDate: null };

class HemaAdapter implements SourceAdapter {
  id = "hema";
  label = "河马";
  site = HOST;
  categories(): string[] {
    return CATEGORIES.map(([name]) => name);
  }
  sorts(): ("hot" | "new")[] {
    return [];
  }
  async catalog(opts: { category: string; page: number }): Promise<CatalogResult> {
    const picked = CATEGORIES.find(([name]) => name === opts.category) ?? DEFAULT_CATEGORY;
    const pp = await pageProps(`/browse/${picked[1]}${opts.page > 1 ? `/${opts.page}` : ""}`);
    const items = ((pp.bookList ?? []) as HmItem[])
      .map(norm)
      .filter((s): s is SeriesSummary => s !== null);
    const rawPages = Number(pp.pages);
    const totalPages = Number.isFinite(rawPages) && rawPages >= 1 ? Math.floor(rawPages) : undefined;
    return {
      items,
      page: opts.page,
      hasMore: items.length > 0 && opts.page < (totalPages ?? 0),
      ...(totalPages !== undefined ? { totalPages } : {}),
      source: this.id,
    };
  }
  async search(q: string): Promise<SearchGroup> {
    const res = await fetch(`${HOST}/seo/video/6007`, {
      method: "POST",
      signal: AbortSignal.timeout(8000),
      headers: { ...HEADERS, origin: HOST, "content-type": "application/json" },
      // index 从 1 起（传 0 上游报参数非法）
      body: JSON.stringify({ sourceType: 1, keyword: q, index: 1 }),
    });
    if (!res.ok) throw new Error(`HEMA_HTTP_${res.status}`);
    const data = (await res.json()) as {
      retCode?: number;
      data?: { bookList?: HmItem[]; list?: HmItem[]; videoList?: HmItem[] };
    };
    if (data.retCode !== 0) throw new Error(`HEMA_RET_${data.retCode}`);
    const items = (data.data?.bookList ?? data.data?.list ?? data.data?.videoList ?? [])
      .map(norm)
      .filter((s): s is SeriesSummary => s !== null);
    return { source: this.id, sourceLabel: this.label, items, hasMore: false };
  }
  async detail(id: string): Promise<SeriesDetail> {
    const pp = await pageProps(`/drama/${encodeURIComponent(id)}`);
    const info = (pp.bookInfoVo ?? undefined) as HmItem | undefined;
    const summary = norm(info);
    if (!summary || !info) throw new Error("HEMA_NOT_FOUND");
    const chapters = (pp.chapterList ?? []) as HmChapter[];
    const episodes = chapters.map((c, i) => {
      const paid = c.isCharge !== "0";
      return {
        ep: c.chapterIndex ?? i + 1,
        title: c.chapterName ?? `第 ${i + 1} 集`,
        locked: paid,
        lockedReason: paid ? "付费内容" : undefined,
      };
    });
    return {
      summary: { ...summary, updatedEps: episodes.length || summary.updatedEps },
      desc: info.introduction ?? "",
      episodes,
      publicData: EMPTY_PUBLIC,
    };
  }
  async playLink(id: string, ep: number, quality: string): Promise<PlayLinkResult> {
    // 每次取链重读详情页（规格：不复用免费/付费判定）
    const pp = await pageProps(`/drama/${encodeURIComponent(id)}`);
    const chapters = (pp.chapterList ?? []) as HmChapter[];
    const c = chapters.find((x) => x.chapterIndex === ep) ?? chapters[ep - 1];
    const url = c?.isCharge === "0" ? (c.chapterVideoVo?.mp4720p || c.chapterVideoVo?.mp4 || "") : "";
    if (!url) {
      return {
        url: "",
        quality,
        codec: "",
        variants: [],
        unplayable: true,
        unplayableReason: "该集为付费内容或无可用流",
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
    const pp = await pageProps(`/drama/${encodeURIComponent(id)}`);
    const chapters = (pp.chapterList ?? []) as HmChapter[];
    const byIndex = new Map<number, HmChapter>();
    chapters.forEach((c, idx) => byIndex.set(c.chapterIndex ?? idx + 1, c));
    const guardCache = new Map<string, { ok: boolean; reason?: string }>();
    const out = [];
    for (let i = 0; i < eps.length; i++) {
      const ep = eps[i]!;
      const c = byIndex.get(ep) ?? chapters[ep - 1];
      const url = c?.isCharge === "0" ? (c.chapterVideoVo?.mp4720p || c.chapterVideoVo?.mp4 || "") : "";
      if (!url) {
        out.push({
          ep,
          url: "",
          fileName: fileNames[i] ?? "",
          ok: false,
          reason: "该集为付费内容或无可用流",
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

export const adapter: SourceAdapter = new HemaAdapter();
