import { describe, expect, it } from "vitest";
import { countPrimaryInGroup, normalizeSearchText, rankSearchGroups } from "@/lib/search-rank";
import type { SearchGroup, SeriesSummary } from "@/lib/source/types";

function mk(id: string, title: string, source = "hongguo", tags: string[] = []): SeriesSummary {
  return {
    id,
    source,
    title,
    cover: "",
    tags,
    status: "fin",
    updatedEps: 60,
    totalEps: 60,
    heat: "100万",
  };
}

describe("search-rank 相关度分级与折叠", () => {
  it("normalizeSearchText 归一化大小写、全角与标点空格", () => {
    expect(normalizeSearchText("《闪婚厚爱：老公的马甲藏不住了》")).toBe("闪婚厚爱老公的马甲藏不住了");
    expect(normalizeSearchText("AI 恋人的第七天")).toBe("ai恋人的第七天");
  });

  it("跨源按相关度重排：备用源的精确命中排在主源的泛召回凑数剧之前", () => {
    const groups: SearchGroup[] = [
      {
        source: "hongguo",
        sourceLabel: "红果",
        hasMore: false,
        items: [
          mk("hg-1", "闪婚后傅总每天求贴贴", "hongguo", ["闪婚"]),
          mk("hg-2", "人在花都战神归来", "hongguo", ["都市"]),
          mk("hg-3", "闪婚厚爱:老公的马甲藏不住了", "hongguo", ["甜宠"]),
        ],
      },
      {
        source: "xifan",
        sourceLabel: "西饭",
        hasMore: false,
        items: [
          mk("xf-1", "闪婚厚爱老公的马甲藏不住了", "xifan", ["甜宠"]),
          mk("xf-2", "豪门闪婚替嫁新娘", "xifan", ["豪门"]),
        ],
      },
    ];

    const r = rankSearchGroups("闪婚厚爱老公的马甲藏不住了", groups);
    expect(r.usedFallback).toBe(false);
    // 两个源的精确匹配均进主区，且同档位红果优先于西饭
    expect(r.primary.map((x) => `${x.item.source}:${x.item.id}`)).toEqual([
      "hongguo:hg-3",
      "xifan:xf-1",
    ]);
    // 上游泛召回与纯推荐凑数全部折叠进 related，且部分命中的排在完全不沾边的之前
    expect(r.related.map((x) => `${x.item.source}:${x.item.id}`)).toEqual([
      "hongguo:hg-1",
      "xifan:xf-2",
      "hongguo:hg-2",
    ]);
  });

  it("长剧名漏字或轻微错别字仍留在主区，而只撞高频词的剧折叠进 related", () => {
    const groups: SearchGroup[] = [
      {
        source: "hongguo",
        sourceLabel: "红果",
        hasMore: false,
        items: [
          mk("1", "重生七零:军嫂带娃虐渣去"),
          mk("2", "重生后我虐渣男成首富"),
          mk("3", "七零年代种田致富"),
        ],
      },
    ];

    // 漏了标点、词序微调（"去虐渣" vs "虐渣去"）
    const r = rankSearchGroups("重生七零军嫂带娃去虐渣", groups);
    expect(r.primary.map((x) => x.item.id)).toEqual(["1"]);
    expect(r.related.map((x) => x.item.id)).toEqual(["2", "3"]);
  });

  it("短词题材搜索命中标签时不误杀", () => {
    const groups: SearchGroup[] = [
      {
        source: "hongguo",
        sourceLabel: "红果",
        hasMore: false,
        items: [
          mk("4", "山神爷爷的便利店", "hongguo", ["漫剧", "治愈"]),
          mk("5", "逆天神瞳", "hongguo", ["漫剧", "热血"]),
          mk("8", "人在花都,战神归来", "hongguo", ["都市", "爽文"]),
        ],
      },
    ];

    const r = rankSearchGroups("漫剧", groups);
    expect(r.primary.map((x) => x.item.id)).toEqual(["4", "5"]);
    expect(r.related.map((x) => x.item.id)).toEqual(["8"]);
  });

  it("多词空格搜索全部词命中标题进主区", () => {
    const groups: SearchGroup[] = [
      {
        source: "hongguo",
        sourceLabel: "红果",
        hasMore: false,
        items: [
          mk("2", "重生七零:军嫂带娃虐渣去"),
          mk("9", "重生之豪门千金"),
        ],
      },
    ];

    const r = rankSearchGroups("重生 军嫂", groups);
    expect(r.primary.map((x) => x.item.id)).toEqual(["2"]);
    expect(r.related.map((x) => x.item.id)).toEqual(["9"]);
  });

  it("无高相关命中时：在途不抢先上屏，全部返回后自动兜底防白屏", () => {
    const groups: SearchGroup[] = [
      {
        source: "hongguo",
        sourceLabel: "红果",
        hasMore: false,
        items: [mk("a", "某演员主演短剧A"), mk("b", "某演员主演短剧B")],
      },
    ];

    // 搜索中（fallbackToAll=false）：主区为空，全部放 related，避免备用源无关剧先闪烁
    const pending = rankSearchGroups("柯淳", groups, { fallbackToAll: false });
    expect(pending.primary).toHaveLength(0);
    expect(pending.related).toHaveLength(2);
    expect(pending.usedFallback).toBe(false);

    // 全部源完成后（fallbackToAll=true）：整体降级到主区兜底，保上游原序
    const done = rankSearchGroups("柯淳", groups, { fallbackToAll: true });
    expect(done.usedFallback).toBe(true);
    expect(done.primary.map((x) => x.item.id)).toEqual(["a", "b"]);
    expect(done.related).toHaveLength(0);
  });

  it("同源去重且 countPrimaryInGroup 统计准确", () => {
    const g: SearchGroup = {
      source: "hongguo",
      sourceLabel: "红果",
      hasMore: false,
      items: [
        mk("1", "长夜将明"),
        mk("1", "长夜将明"),
        mk("2", "无关推荐"),
      ],
    };
    const r = rankSearchGroups("长夜将明", [g]);
    expect(r.primary).toHaveLength(1);
    expect(r.related).toHaveLength(1);
    expect(countPrimaryInGroup("长夜将明", g)).toBe(1);
  });
});
