import type {
  CatalogResult,
  ChannelDef,
  FilterOption,
  PlayLinkResult,
  PublicData,
  SearchGroup,
  SeriesDetail,
  SeriesSummary,
} from "./types";
import type { SourceAdapter } from "./adapter";
import { getEnv } from "../env";
import { WEB_ORIGIN } from "./hongguo/web-base";
import { HONGGUO_CHANNELS } from "./hongguo";

/**
 * 固定数据模式（测试专用）：文字内容取自原型 design-demos/01-portal.html 内置演示数据。
 * 海报引用 design-demos/assets/ 原图（经 /test-assets 路由提供，不复制进版本库）。
 * 默认关闭；仅 MINGDRAMA_FIXED_DATA=1 时可用。
 */

export interface FixedDrama extends Omit<SeriesSummary, "cover"> {
  img: string;
  desc: string;
}

export const FIXED_DRAMAS: FixedDrama[] = [
  {
    id: "1",
    source: "hongguo",
    title: "闪婚厚爱:老公的马甲藏不住了",
    tags: ["甜宠", "逆袭"],
    status: "fin",
    updatedEps: 80,
    totalEps: 80,
    heat: "9200万",
    img: "/test-assets/posters/p01_shanhun.jpg",
    desc: "为救重病母亲,平凡女孩替嫁豪门。本以为是契约婚姻,却意外揭开丈夫层层马甲,先婚后爱的拉扯日常。",
  },
  {
    id: "2",
    source: "hongguo",
    title: "重生七零:军嫂带娃虐渣去",
    tags: ["穿越", "复仇"],
    status: "serial",
    updatedEps: 62,
    totalEps: 85,
    heat: "8700万",
    img: "/test-assets/posters/p02_chongsheng.jpg",
    newEps: 3,
    desc: "带娃重生回七零年代,手撕渣亲、搞事业两不误,冷面军官丈夫逐步真香,追妻火葬场。",
  },
  {
    id: "3",
    source: "hongguo",
    title: "长夜将明",
    tags: ["悬疑", "情感"],
    status: "fin",
    updatedEps: 72,
    totalEps: 72,
    heat: "7800万",
    img: "/test-assets/posters/p03_changye.jpg",
    desc: "一桩尘封旧案牵出两代人恩怨,女刑警抽丝剥茧,真相在长夜尽头等你。",
  },
  {
    id: "4",
    source: "hongguo",
    title: "山神爷爷的便利店",
    tags: ["漫剧", "治愈"],
    status: "fin",
    updatedEps: 40,
    totalEps: 40,
    heat: "6100万",
    img: "/test-assets/posters/p04_shanshan.jpg",
    desc: "深山便利店的深夜营业,来往的都是奇奇怪怪的客人,每集一个温暖小故事。",
  },
  {
    id: "5",
    source: "hongguo",
    title: "逆天神瞳",
    tags: ["漫剧", "热血"],
    status: "serial",
    updatedEps: 88,
    totalEps: 120,
    heat: "8400万",
    img: "/test-assets/posters/p05_nitian.jpg",
    desc: "废柴少年觉醒神瞳,看破万物弱点,一路逆天改命,踏碎宗门偏见。",
  },
  {
    id: "6",
    source: "hongguo",
    title: "AI 恋人的第七天",
    tags: ["AI", "甜宠"],
    status: "fin",
    updatedEps: 30,
    totalEps: 30,
    heat: "4200万",
    img: "/test-assets/posters/p06_ailianren.jpg",
    desc: "与 AI 恋人相处的第七天,她开始问出不该问的问题。",
  },
  {
    id: "7",
    source: "hongguo",
    title: "云端求生指南",
    tags: ["AI", "悬疑"],
    status: "serial",
    updatedEps: 12,
    totalEps: 24,
    heat: "5300万",
    img: "/test-assets/posters/p07_yunduan.jpg",
    desc: "服务器关闭前的 72 小时,数字世界里的求生游戏。",
  },
  {
    id: "8",
    source: "hongguo",
    title: "人在花都,战神归来",
    tags: ["都市", "爽文"],
    status: "fin",
    updatedEps: 96,
    totalEps: 96,
    heat: "7600万",
    img: "/test-assets/posters/p08_zhanshen.jpg",
    desc: "五年沉淀,战神归来,昔日侮辱今日百倍奉还。",
  },
  {
    id: "9",
    source: "hongguo",
    title: "巷子口的私房菜",
    tags: ["美食", "治愈"],
    status: "fin",
    updatedEps: 48,
    totalEps: 48,
    heat: "5900万",
    img: "/test-assets/posters/p09_sifangcai.jpg",
    desc: "老巷深处的私房菜馆,一道菜一段人生,治愈每一个深夜食客。",
  },
  {
    id: "10",
    source: "hongguo",
    title: "赘婿的巅峰人生",
    tags: ["逆袭", "都市"],
    status: "fin",
    updatedEps: 88,
    totalEps: 88,
    heat: "6800万",
    img: "/test-assets/posters/p10_zhuixu.jpg",
    desc: "被家族轻视的赘婿,暗中执掌商业帝国,一步步走向巅峰。",
  },
  {
    id: "11",
    source: "hongguo",
    title: "迷雾列车",
    tags: ["漫剧", "悬疑"],
    status: "serial",
    updatedEps: 20,
    totalEps: 36,
    heat: "7100万",
    img: "/test-assets/posters/p11_miwu.jpg",
    newEps: 1,
    desc: "一列永不到站的列车,乘客一个接一个消失,而你有 36 站的时间找出真相。",
  },
  {
    id: "12",
    source: "hongguo",
    title: "妈妈的朋友圈",
    tags: ["家庭", "喜剧"],
    status: "fin",
    updatedEps: 56,
    totalEps: 56,
    heat: "4900万",
    img: "/test-assets/posters/p12_mama.jpg",
    desc: "妈妈学会发朋友圈之后,全家鸡飞狗跳又温暖。",
  },
];

/** 首次公开日期（上新日历；与原型演示日历一致） */
export const FIXED_RELEASE_DATES: Record<string, string> = {
  "2": "2026-11-22",
  "11": "2026-11-21",
  "5": "2026-11-19",
  "7": "2026-11-19",
  "12": "2026-11-16",
  "4": "2026-11-11",
};

function stripImg(d: FixedDrama): SeriesSummary {
  const { desc: _desc, img, ...s } = d;
  return { ...s, cover: img };
}

const byId = (id: string) => FIXED_DRAMAS.find((d) => d.id === id);

const isComic = (d: FixedDrama) => d.tags.includes("漫剧");
const isAi = (d: FixedDrama) => d.tags.includes("AI");
const isReal = (d: FixedDrama) => !isComic(d) && !isAi(d);

function channelPool(channel: string): FixedDrama[] {
  if (channel === "comic-drama") return FIXED_DRAMAS.filter(isComic);
  if (channel === "ai-drama") return FIXED_DRAMAS.filter(isAi);
  return FIXED_DRAMAS.filter(isReal);
}

function channelGenres(channel: string): FilterOption[] {
  const tags = Array.from(
    new Set(
      channelPool(channel)
        .flatMap((d) => d.tags)
        .filter((t) => t !== "漫剧" && t !== "AI"),
    ),
  );
  return [{ id: "", label: "全部" }, ...tags.map((t) => ({ id: t, label: t }))];
}

function boardItems(board: string): FixedDrama[] {
  const byHeat = (a: FixedDrama, b: FixedDrama) => parseInt(b.heat) - parseInt(a.heat);
  if (board === "new-drama") return FIXED_DRAMAS.slice().sort((a, b) => Number(b.id) - Number(a.id));
  if (board === "hot-real-drama") return FIXED_DRAMAS.filter(isReal).sort(byHeat);
  if (board === "hot-comic-drama") return FIXED_DRAMAS.filter(isComic).sort(byHeat);
  if (board === "hot-ai-drama") return FIXED_DRAMAS.filter(isAi).sort(byHeat);
  if (board === "prestige-drama") return FIXED_DRAMAS.slice().sort((a, b) => b.totalEps - a.totalEps);
  return FIXED_DRAMAS.slice().sort(byHeat);
}

export class FixedDataAdapter implements SourceAdapter {
  id = "hongguo" as const;
  label = "红果";
  site = WEB_ORIGIN;
  available() {
    return true;
  }
  channels(): ChannelDef[] {
    return HONGGUO_CHANNELS;
  }
  categories(): string[] {
    return [];
  }
  sorts(): ("hot" | "new")[] {
    return [];
  }
  async catalog(opts: {
    category: string;
    genre?: string;
    page: number;
    sort: "hot" | "new";
  }): Promise<CatalogResult> {
    if (opts.category === "recommend") {
      // 原型首页热播网格的固定顺序 [2,5,11,1,8,9,3,10]
      const order = ["2", "5", "11", "1", "8", "9", "3", "10"];
      const items = order.map((id) => byId(id)!).filter(Boolean).map(stripImg);
      return { items, page: opts.page, hasMore: false, totalPages: 1, source: this.id };
    }
    if (opts.category === "rank") {
      const items = boardItems(opts.genre || "hot-drama").map(stripImg);
      return { items, page: opts.page, hasMore: false, totalPages: 1, source: this.id };
    }
    if (
      opts.category === "new-drama" ||
      opts.category === "prestige-drama" ||
      opts.category === "hot-search-drama" ||
      opts.category.startsWith("hot-")
    ) {
      return {
        items: boardItems(opts.category).map(stripImg),
        page: opts.page,
        hasMore: false,
        totalPages: 1,
        source: this.id,
      };
    }
    if (opts.category === "real-drama" || opts.category === "comic-drama" || opts.category === "ai-drama") {
      const pool = channelPool(opts.category);
      const filtered = opts.genre ? pool.filter((d) => d.tags.includes(opts.genre!)) : pool;
      const items = filtered
        .slice()
        .sort((a, b) => parseInt(b.heat) - parseInt(a.heat))
        .map(stripImg);
      return {
        items,
        page: opts.page,
        hasMore: false,
        totalPages: 1,
        source: this.id,
        genres: channelGenres(opts.category),
      };
    }
    // 兼容旧入参（如「全部」或直接传标签名）
    const list = FIXED_DRAMAS.filter((d) => opts.category === "全部" || d.tags.includes(opts.category))
      .slice()
      .sort((a, b) =>
        opts.sort === "hot" ? parseInt(b.heat) - parseInt(a.heat) : Number(b.id) - Number(a.id),
      );
    return { items: list.map(stripImg), page: opts.page, hasMore: false, totalPages: 1, source: this.id };
  }
  async search(q: string): Promise<SearchGroup> {
    const items = FIXED_DRAMAS.filter(
      (d) =>
        d.title.includes(q) ||
        d.tags.some((t) => t.includes(q)) ||
        q.split("").every((ch) => d.title.includes(ch)),
    ).map(stripImg);
    return {
      source: this.id,
      sourceLabel: "红果",
      items,
      hasMore: false,
      failed: false,
    };
  }
  async detail(id: string): Promise<SeriesDetail> {
    const d = byId(id) ?? byId("2")!;
    const episodes = Array.from({ length: d.totalEps }, (_, i) => ({
      ep: i + 1,
      title: `第 ${i + 1} 集`,
      locked: d.status === "serial" && i + 1 > d.updatedEps,
    }));
    return {
      summary: stripImg(d),
      desc: d.desc,
      episodes,
      publicData: await this.publicData(id),
    };
  }
  async publicData(_id: string): Promise<PublicData> {
    return {
      score: _id === "3" ? 8.1 : 8.6,
      scoreCount: "3.2 万",
      likes: "1.2 万",
      firstPublicDate: FIXED_RELEASE_DATES[_id] ?? "2026-10-01",
    };
  }
  async playLink(id: string, ep: number, quality: string): Promise<PlayLinkResult> {
    const d = byId(id) ?? byId("2")!;
    const locked = d.status === "serial" && ep > d.updatedEps;
    if (locked) {
      return {
        url: "",
        quality,
        codec: "bytevc2",
        variants: [],
        unplayable: true,
        unplayableReason:
          "此集仅提供 ByteVC2 编码流,浏览器无解码方案(与官方 Web 行为一致)。可尝试其他集或等待转码源。",
      };
    }
    // 固定模式指向本地生成的测试视频（无网络、无真实上游字节）
    const url = "/test-media/mingdrama-test.mp4";
    return {
      url,
      quality,
      codec: "h264",
      variants: [
        { quality: "1080P", codec: "h264", width: 1080, height: 1920, encrypted: false, url },
        { quality: "720P", codec: "h264", width: 720, height: 1280, encrypted: false, url },
      ],
    };
  }
  async downloadLinks(
    id: string,
    eps: number[],
    quality: string,
    fileNames: string[],
  ): Promise<{ ep: number; url: string; fileName: string; ok: boolean; reason?: string }[]> {
    const d = byId(id) ?? byId("2")!;
    return eps.map((ep, i) => {
      const locked = d.status === "serial" && ep > d.updatedEps;
      return {
        ep,
        url: locked ? "" : "/test-media/mingdrama-test.mp4",
        fileName: fileNames[i] ?? `${d.title}/第${ep}集.mp4`,
        ok: !locked,
        reason: locked ? "无可用的未加密流(仅 ByteVC2)" : undefined,
      };
    });
  }
  async sequel(id: string): Promise<SeriesSummary[]> {
    // 演示：同标签的其他剧视为疑似续作
    const d = byId(id);
    if (!d) return [];
    return FIXED_DRAMAS.filter(
      (x) => x.id !== d.id && x.tags.some((t) => d.tags.includes(t)),
    ).slice(0, 3).map(stripImg);
  }
  async releaseDates(id: string): Promise<string | null> {
    return FIXED_RELEASE_DATES[id] ?? null;
  }
}

/** 固定模式下素材根目录可写性校验（测试环境自检） */
export function fixedDataReady(): boolean {
  const env = getEnv();
  return env.fixedData;
}
