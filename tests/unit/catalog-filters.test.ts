import { beforeEach, describe, expect, it, vi } from "vitest";

// 拦掉官网请求：只记录地址，按地址返回榜单页/分类页（行为规格 docs/source-spec.md §1）
const { webGet } = vi.hoisted(() => ({ webGet: vi.fn() }));
vi.mock("@/lib/source/hongguo/web-base", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  webGet: (url: string) => webGet(url),
}));

import { adapter as hongguo } from "@/lib/source/hongguo";
import { normalizeItem } from "@/lib/source/hongguo/catalog";
import { adapter as hema } from "@/lib/source/hema";
import { adapter as overseas } from "@/lib/source/overseas";
import { adapter as xifan } from "@/lib/source/xifan";

const ORIGIN = "https://hongguoduanju.com";

const routerPage = (loaderData: Record<string, unknown>) =>
  `<script>window._ROUTER_DATA = ${JSON.stringify({ loaderData })};</script>`;

/** 找剧频道、题材、榜单与排序按来源声明（找剧页筛选区据此显示） */
describe("目录筛选项按来源声明", () => {
  beforeEach(() => {
    webGet.mockReset();
    webGet.mockImplementation((url: string) => {
      const path = new URL(url).pathname;
      const seg2 = path.split("/")[2] ?? "";
      return Promise.resolve(
        path.startsWith("/rank/")
          ? routerPage({
              [`rank_${seg2}/page`]: { content: { rankList: [], pagination: { totalPages: 3 } } },
            })
          : routerPage({
              category_$: {
                recommendList: [
                  {
                    series_id: "7700000000000000001",
                    series_name: "测试剧目",
                    series_cover: "https://example.com/a.jpg",
                    tags: ["爱情", "年代"],
                    episode_cnt: 60,
                    hot_score_data: { score: 63770040, text: "6377万热度" },
                  },
                ],
                selectorList: [
                  {
                    row_id: 1,
                    row_name: "全部分类",
                    items: [
                      { selector_item_id: "romance", show_name: "爱情" },
                      { selector_item_id: "period", show_name: "年代" },
                      { selector_item_id: "comeback", show_name: "逆袭" },
                    ],
                  },
                ],
                pagination: { totalPages: 3 },
              },
            }),
      );
    });
  });

  it("红果：声明频道（真人/漫剧/AI/榜单）与 7 个榜单，不声明假排序", () => {
    const channels = hongguo.channels?.() ?? [];
    expect(channels.map((c) => [c.id, c.label])).toEqual([
      ["real-drama", "真人"],
      ["comic-drama", "漫剧"],
      ["ai-drama", "AI"],
      ["rank", "榜单"],
    ]);
    const rank = channels.find((c) => c.id === "rank");
    expect(rank?.subOptions?.map((b) => b.id)).toContain("hot-drama");
    expect(rank?.subOptions?.map((b) => b.id)).toContain("new-drama");
    expect(hongguo.sorts()).toEqual([]);
  });

  it("红果：分类频道返回官网动态题材（含「全部」），并读取 hot_score_data 热度", async () => {
    const r = await hongguo.catalog({ category: "real-drama", page: 1, sort: "hot" });
    expect(webGet).toHaveBeenCalledWith(`${ORIGIN}/category/real-drama?page=1`);
    expect(r.genres).toEqual([
      { id: "", label: "全部" },
      { id: "romance", label: "爱情" },
      { id: "period", label: "年代" },
      { id: "comeback", label: "逆袭" },
    ]);
    expect(r.items[0]?.heat).toBe("6377万");
    expect(r.totalPages).toBe(3);
    expect(r.hasMore).toBe(true);
  });

  it("红果：频道 + 具体题材透传到官网分类页路径", async () => {
    await hongguo.catalog({ category: "real-drama", genre: "romance", page: 2, sort: "hot" });
    expect(webGet).toHaveBeenLastCalledWith(`${ORIGIN}/category/real-drama/romance?page=2`);
  });

  it("红果：榜单频道按子项取对应官网榜单（含真实新剧榜）", async () => {
    await hongguo.catalog({ category: "rank", genre: "hot-drama", page: 1, sort: "hot" });
    await hongguo.catalog({ category: "rank", genre: "new-drama", page: 1, sort: "hot" });
    await hongguo.catalog({ category: "rank", genre: "prestige-drama", page: 1, sort: "hot" });
    expect(webGet.mock.calls.map(([url]) => String(url))).toEqual([
      `${ORIGIN}/rank/hot-drama?page=1`,
      `${ORIGIN}/rank/new-drama?page=1`,
      `${ORIGIN}/rank/prestige-drama?page=1`,
    ]);
  });

  it("红果：直接传入英文榜单代号（首页热播/最新、冒烟脚本）原样透传", async () => {
    await hongguo.catalog({ category: "new-drama", page: 2, sort: "hot" });
    await hongguo.catalog({ category: "comic-drama", page: 2, sort: "hot" });
    expect(webGet.mock.calls.map(([url]) => String(url))).toEqual([
      `${ORIGIN}/rank/new-drama?page=2`,
      `${ORIGIN}/category/comic-drama?page=2`,
    ]);
  });

  it("西饭、河马有扁平题材但没有频道与排序；海外源全部为空", () => {
    for (const adapter of [xifan, hema, overseas]) {
      expect(adapter.sorts()).toEqual([]);
      expect(adapter.channels?.() ?? []).toEqual([]);
    }
    for (const adapter of [xifan, hema]) {
      expect(adapter.categories().length).toBeGreaterThan(1);
    }
    expect(overseas.categories()).toEqual([]);
  });

  it("红果条目解析：全N集(即使 series_status=1)判完结；更新至N集判连载；榜单读 episodeCount 且状态标未知", () => {
    const fin = normalizeItem({
      series_id: "7704577081954274328",
      series_name: "母凭子贵后被皇家宠上天3",
      episode_cnt: 71,
      episode_right_text: "全71集",
      series_episode_info: { episode_cnt: 71, episode_total_cnt: 71, series_status: 1 },
      hot_score_data: { text: "6377万热度" },
    });
    expect(fin).toMatchObject({ status: "fin", totalEps: 71, updatedEps: 71, heat: "6377万" });
    expect(fin?.statusUnknown).toBeUndefined();

    const serial = normalizeItem({
      series_id: "7704577081954274329",
      series_name: "连载测试剧",
      episode_right_text: "更新至20集",
      series_episode_info: { episode_cnt: 20, episode_total_cnt: 80, series_status: 1 },
    });
    expect(serial).toMatchObject({ status: "serial", totalEps: 80, updatedEps: 20 });

    const rankItem = normalizeItem({
      seriesId: "7711348853382843454",
      title: "榜单测试剧",
      episodeCount: 140,
      heatText: "7750万热度",
    });
    expect(rankItem).toMatchObject({ totalEps: 140, updatedEps: 140, statusUnknown: true, heat: "7750万" });
  });
});
