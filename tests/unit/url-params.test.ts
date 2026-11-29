import { describe, expect, it } from "vitest";

import { buildBrowseQuery, buildSearchQuery, parseBrowseParams, parseSearchQ } from "@/lib/url-params";

/** 找剧页/搜索页 URL 参数归一化（0001 计划 §2.2 / §2.3） */
describe("找剧页参数解析", () => {
  it("空参数回落默认值（红果 / 全部 / 最热 / 第 1 页）", () => {
    const p = parseBrowseParams(new URLSearchParams(""));
    expect(p).toEqual({
      source: "hongguo",
      channel: "",
      genre: "",
      flatCat: "",
      st: "全部",
      sort: "hot",
      page: 1,
    });
  });

  it("读取 channel/genre/st/sort/page", () => {
    const p = parseBrowseParams(
      new URLSearchParams("channel=real-drama&genre=%E7%94%9C%E5%AE%A0&st=%E5%AE%8C%E7%BB%93&sort=new&page=3"),
    );
    expect(p.channel).toBe("real-drama");
    expect(p.genre).toBe("甜宠");
    expect(p.st).toBe("完结");
    expect(p.sort).toBe("new");
    expect(p.page).toBe(3);
  });

  it("非默认来源带 ?source=", () => {
    const p = parseBrowseParams(new URLSearchParams("source=hema"));
    expect(p.source).toBe("hema");
  });

  it("旧参 ?cat= 频道别名落到频道", () => {
    for (const [cat, channel] of [
      ["漫剧", "comic-drama"],
      ["comic-drama", "comic-drama"],
      ["AI", "ai-drama"],
      ["真人", "real-drama"],
    ] as const) {
      const p = parseBrowseParams(new URLSearchParams(`cat=${encodeURIComponent(cat)}`));
      expect(p.channel).toBe(channel);
      expect(p.genre).toBe("");
      expect(p.flatCat).toBe("");
    }
  });

  it("旧参 ?cat= 普通题材同时落到 genre 与 flatCat", () => {
    const p = parseBrowseParams(new URLSearchParams(`cat=${encodeURIComponent("都市")}`));
    expect(p.channel).toBe("");
    expect(p.genre).toBe("都市");
    expect(p.flatCat).toBe("都市");
  });

  it("channel 与 cat 同时存在时 channel 优先，cat 忽略", () => {
    const p = parseBrowseParams(new URLSearchParams("channel=rank&cat=漫剧"));
    expect(p.channel).toBe("rank");
    expect(p.genre).toBe("");
  });

  it("非法 st/sort/page 一律回落默认", () => {
    const p = parseBrowseParams(new URLSearchParams("st=%E4%B8%8D%E5%AD%98%E5%9C%A8&sort=xx&page=0"));
    expect(p.st).toBe("全部");
    expect(p.sort).toBe("hot");
    expect(p.page).toBe(1);
    expect(parseBrowseParams(new URLSearchParams("page=abc")).page).toBe(1);
    expect(parseBrowseParams(new URLSearchParams("page=-2")).page).toBe(1);
    expect(parseBrowseParams(new URLSearchParams("page=2.5")).page).toBe(1);
  });
});

describe("找剧页查询串构建", () => {
  it("全部默认值时返回空串", () => {
    expect(
      buildBrowseQuery({ source: "hongguo", channel: "", genre: "", st: "全部", sort: "hot", page: 1 }),
    ).toBe("");
  });

  it("非默认值全部写入且顺序稳定", () => {
    expect(
      buildBrowseQuery({
        source: "hema",
        channel: "real-drama",
        genre: "甜宠",
        st: "完结",
        sort: "new",
        page: 2,
      }),
    ).toBe("?source=hema&channel=real-drama&genre=%E7%94%9C%E5%AE%A0&st=%E5%AE%8C%E7%BB%93&sort=new&page=2");
  });

  it("部分非默认值时省略默认项", () => {
    expect(
      buildBrowseQuery({ source: "hongguo", channel: "rank", genre: "", st: "全部", sort: "hot", page: 1 }),
    ).toBe("?channel=rank");
  });

  it("中文题材正确编码，解析回读一致（往返）", () => {
    const q = buildBrowseQuery({
      source: "hongguo",
      channel: "real-drama",
      genre: "逆袭",
      st: "全部",
      sort: "hot",
      page: 1,
    });
    expect(q).toBe("?channel=real-drama&genre=%E9%80%86%E8%A2%AD");
    const back = parseBrowseParams(new URLSearchParams(q.replace("?", "")));
    expect(back.channel).toBe("real-drama");
    expect(back.genre).toBe("逆袭");
  });
});

describe("搜索词 URL 同步", () => {
  it("parseSearchQ 读取并裁剪空白", () => {
    expect(parseSearchQ(new URLSearchParams("q=%E9%97%AA%E5%A9%9A"))).toBe("闪婚");
    expect(parseSearchQ(new URLSearchParams("q=%20"))).toBe("");
    expect(parseSearchQ(new URLSearchParams(""))).toBe("");
  });

  it("buildSearchQuery 空词返回空串（移除 ?q）", () => {
    expect(buildSearchQuery("")).toBe("");
    expect(buildSearchQuery("   ")).toBe("");
  });

  it("buildSearchQuery 非空词编码", () => {
    expect(buildSearchQuery("闪婚")).toBe("?q=%E9%97%AA%E5%A9%9A");
  });

  it("搜索词往返一致", () => {
    const q = buildSearchQuery("重生 七零");
    expect(parseSearchQ(new URLSearchParams(q.replace("?", "")))).toBe("重生 七零");
  });
});
