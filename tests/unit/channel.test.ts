import { describe, expect, it } from "vitest";
import { pickDefaultChannel, resolveHomeTabs } from "@/lib/channel";
import { HONGGUO_CHANNELS } from "@/lib/source/hongguo";

describe("pickDefaultChannel：AI > 漫剧 > 真人 > 接口回传首项", () => {
  it("红果标准频道（真人/漫剧/AI/榜单）保持展示顺序并默认命中 AI", () => {
    const picked = pickDefaultChannel(HONGGUO_CHANNELS);
    expect(picked?.id).toBe("ai-drama");
    expect(picked?.label).toBe("AI");
  });

  it("没有 AI 时退到漫剧", () => {
    const picked = pickDefaultChannel([
      { id: "real-drama", label: "真人" },
      { id: "comic-drama", label: "漫剧" },
      { id: "rank", label: "榜单" },
    ]);
    expect(picked?.id).toBe("comic-drama");
  });

  it("没有 AI 与漫剧时退到真人", () => {
    const picked = pickDefaultChannel([
      { id: "rank", label: "榜单" },
      { id: "real-drama", label: "真人" },
    ]);
    expect(picked?.id).toBe("real-drama");
  });

  it("AI / 漫剧 / 真人 均不存在时回落到接口回传的第一个", () => {
    const picked = pickDefaultChannel([
      { id: "suspense", label: "悬疑剧场" },
      { id: "romance", label: "甜宠专场" },
    ]);
    expect(picked?.id).toBe("suspense");
  });

  it("兼容通过 label 匹配（如 AI剧 / 动态漫剧 / 真人短剧），不误伤含 ai 子串的英文词", () => {
    expect(
      pickDefaultChannel([
        { id: "c1", label: "Daily" },
        { id: "c2", label: "AI剧" },
      ])?.id,
    ).toBe("c2");
    expect(
      pickDefaultChannel([
        { id: "c1", label: "Daily" },
        { id: "c2", label: "动态漫剧" },
      ])?.id,
    ).toBe("c2");
    expect(
      pickDefaultChannel([
        { id: "c1", label: "Daily" },
        { id: "c2", label: "真人短剧" },
      ])?.id,
    ).toBe("c2");
    expect(
      pickDefaultChannel([
        { id: "c1", label: "悬疑" },
        { id: "c2", label: "Daily" },
      ])?.id,
    ).toBe("c1");
  });

  it("空列表返回 null", () => {
    expect(pickDefaultChannel([])).toBeNull();
  });
});

describe("resolveHomeTabs：首页热播短剧 Tab 构造与默认选中", () => {
  it("红果来源保留 原展示顺序 真人/最新/漫剧/AI 且默认选中 AI", () => {
    const res = resolveHomeTabs({ id: "hongguo", channels: HONGGUO_CHANNELS, categories: [] });
    expect(res.tabs).toEqual([
      { id: "real-drama", label: "真人" },
      { id: "new-drama", label: "最新" },
      { id: "comic-drama", label: "漫剧" },
      { id: "ai-drama", label: "AI" },
    ]);
    expect(res.defaultTab).toBe("ai-drama");
  });

  it("接口频道不含 AI/漫剧/真人 时默认选中接口第一个频道，不被「最新」抢占", () => {
    const res = resolveHomeTabs({
      id: "custom",
      channels: [
        { id: "urban", label: "都市" },
        { id: "ancient", label: "古装" },
        { id: "rank", label: "榜单", subOptions: [{ id: "new-drama", label: "新剧榜" }] },
      ],
      categories: [],
    });
    expect(res.tabs.map((t) => t.id)).toEqual(["urban", "new-drama", "ancient"]);
    expect(res.defaultTab).toBe("urban");
  });

  it("扁平来源（无 channels，仅 categories）同样按 AI > 漫剧 > 真人 > 首项 选中", () => {
    const withComic = resolveHomeTabs({
      id: "hema",
      channels: [],
      categories: ["甜宠", "漫剧", "逆袭"],
    });
    expect(withComic.tabs.map((t) => t.id)).toEqual(["甜宠", "漫剧", "逆袭"]);
    expect(withComic.defaultTab).toBe("漫剧");

    const none = resolveHomeTabs({
      id: "xifan",
      channels: [],
      categories: ["甜宠", "逆袭"],
    });
    expect(none.defaultTab).toBe("甜宠");
  });

  it("来源缺失时回落兜底 Tab 并默认选中 AI", () => {
    const res = resolveHomeTabs(null);
    expect(res.tabs.map((t) => t.label)).toEqual(["真人", "最新", "漫剧", "AI"]);
    expect(res.defaultTab).toBe("ai-drama");
  });
});
