import { describe, expect, it, vi } from "vitest";
import {
  findSequelsBySearch,
  normalizeGroupKey,
  parseSeasonInfo,
  rankSequelCandidates,
} from "@/lib/source/sequel";
import type { SeriesSummary } from "@/lib/source/types";

function mk(id: string, title: string, extra: Partial<SeriesSummary> = {}): SeriesSummary {
  return {
    id,
    source: "hongguo",
    title,
    cover: "",
    tags: [],
    status: "fin",
    updatedEps: 60,
    totalEps: 60,
    heat: "100万",
    ...extra,
  };
}

describe("parseSeasonInfo & normalizeGroupKey 剧名主干提取", () => {
  it("准确识别多种季号形态并剥离尾部标点", () => {
    expect(parseSeasonInfo("极品皇太子第2季")).toEqual({ stem: "极品皇太子", season: 2 });
    expect(parseSeasonInfo("废土黑作坊：从造一级弹开始第二季")).toEqual({
      stem: "废土黑作坊:从造一级弹开始",
      season: 2,
    });
    expect(parseSeasonInfo("持械入宋：第一季")).toEqual({ stem: "持械入宋", season: 1 });
    expect(parseSeasonInfo("蜜梨传3")).toEqual({ stem: "蜜梨传", season: 3 });
    expect(parseSeasonInfo("某某剧（二）")).toEqual({ stem: "某某剧", season: 2 });
    expect(parseSeasonInfo("某某剧(3)")).toEqual({ stem: "某某剧", season: 3 });
    expect(parseSeasonInfo("某某剧Ⅱ")).toEqual({ stem: "某某剧", season: 2 });
    expect(parseSeasonInfo("某某剧 S2")).toEqual({ stem: "某某剧", season: 2 });
    expect(parseSeasonInfo("某某剧第二部")).toEqual({ stem: "某某剧", season: 2 });
    expect(parseSeasonInfo("某某剧第2季：王者归来")).toEqual({ stem: "某某剧", season: 2 });
  });

  it("不误杀开头或中间包含「第/季」的剧名，也不误删年份", () => {
    expect(parseSeasonInfo("第一夫人第二季")).toEqual({ stem: "第一夫人", season: 2 });
    expect(parseSeasonInfo("第99次离婚第二季")).toEqual({ stem: "第99次离婚", season: 2 });
    expect(parseSeasonInfo("季总的小娇妻2")).toEqual({ stem: "季总的小娇妻", season: 2 });
    expect(parseSeasonInfo("大明第一权臣第二季")).toEqual({ stem: "大明第一权臣", season: 2 });
    expect(parseSeasonInfo("第一夫人")).toEqual({ stem: "第一夫人", season: null });
    expect(parseSeasonInfo("请回答1988")).toEqual({ stem: "请回答1988", season: null });
    expect(parseSeasonInfo("重返18岁")).toEqual({ stem: "重返18岁", season: null });
    expect(normalizeGroupKey("第一夫人第二季", "1001")).toBe("第一夫人");
    expect(normalizeGroupKey("蜜梨传3", "1002")).toBe("蜜梨传");
  });
});

describe("rankSequelCandidates 续作过滤与排序", () => {
  it("看第二季时将第三季排在首位，过滤掉无关推荐，并排除自身", () => {
    const ranked = rankSequelCandidates("s2", "蜜梨传2", [
      mk("s1", "蜜梨传1"),
      mk("s2", "蜜梨传2"),
      mk("noise", "贬入冷宫，她居然乐疯了"),
      mk("s4", "蜜梨传4"),
      mk("s3", "蜜梨传3"),
    ]);
    expect(ranked.map((x) => x.id)).toEqual(["s3", "s4", "s1"]);
  });

  it("看无编号第一季时优先排第二季", () => {
    const ranked = rankSequelCandidates("100", "极品皇太子", [
      mk("100", "极品皇太子"),
      mk("102", "极品皇太子第3季"),
      mk("101", "极品皇太子第2季"),
      mk("999", "无关推荐"),
    ]);
    expect(ranked.map((x) => x.id)).toEqual(["101", "102"]);
  });

  it("过滤同词根但不同剧名的官网推荐噪声", () => {
    const ranked = rankSequelCandidates("1", "闪婚老公动了心", [
      mk("2", "爷爷逼我闪婚总裁"),
      mk("3", "迟爱也很甜2"),
    ]);
    expect(ranked).toEqual([]);
  });

  it("同 ID 去重时优先保留状态信息更完整的条目", () => {
    const ranked = rankSequelCandidates("1", "蜜梨传2", [
      mk("3", "蜜梨传3", { statusUnknown: true, totalEps: 71 }),
      mk("3", "蜜梨传3", { status: "fin", totalEps: 71 }),
    ]);
    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.statusUnknown).toBeUndefined();
  });

  it("findSequelsBySearch 为西饭/河马等来源提取主干并过滤排序", async () => {
    const detail = vi.fn(async () => ({
      summary: mk("200", "第一夫人第二季", { source: "xifan" }),
      desc: "",
      episodes: [],
      publicData: { score: null, scoreCount: "", likes: "", firstPublicDate: null },
    }));
    const search = vi.fn(async () => ({
      source: "xifan",
      sourceLabel: "西饭",
      hasMore: false,
      items: [
        mk("200", "第一夫人第二季", { source: "xifan" }),
        mk("199", "第一夫人第一季", { source: "xifan" }),
        mk("201", "第一夫人第三季", { source: "xifan" }),
        mk("299", "霸总的小娇妻", { source: "xifan" }),
      ],
    }));

    const out = await findSequelsBySearch({ detail, search }, "200");
    expect(search).toHaveBeenCalledWith("第一夫人");
    expect(out.map((x) => x.id)).toEqual(["201", "199"]);
  });
});
