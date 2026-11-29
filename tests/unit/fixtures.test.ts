import { describe, expect, it } from "vitest";

// 固定数据夹具与原型演示数据的一致性（视觉对照的数据基础）
process.env.MINGDRAMA_FIXED_DATA = "1";

import { FIXED_DRAMAS, FIXED_RELEASE_DATES, FixedDataAdapter } from "@/lib/source/fixtures";
import { selectVariant } from "@/lib/quality";

describe("固定数据夹具（取源层换本地固定数据）", () => {
  const adapter = new FixedDataAdapter();

  it("12 部剧与原型一致", () => {
    expect(FIXED_DRAMAS).toHaveLength(12);
    expect(FIXED_DRAMAS.map((d) => d.id)).toEqual([
      "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12",
    ]);
  });

  it("recommend 返回原型首页固定顺序", async () => {
    const r = await adapter.catalog({ category: "recommend", page: 1, sort: "hot" });
    expect(r.items.map((d) => d.id)).toEqual(["2", "5", "11", "1", "8", "9", "3", "10"]);
  });

  it("锁定集（连载且超过已更新数）返回不可播", async () => {
    const link = await adapter.playLink("2", 70, "auto");
    expect(link.unplayable).toBe(true);
  });

  it("可播集返回本地测试视频地址", async () => {
    const link = await adapter.playLink("2", 62, "auto");
    expect(link.unplayable).toBeFalsy();
    expect(link.url).toBe("/test-media/mingdrama-test.mp4");
  });

  it("频道与动态题材分类：真人/漫剧/AI/榜单，题材不含频道名", async () => {
    const channels = adapter.channels();
    expect(channels.map((c) => c.label)).toEqual(["真人", "漫剧", "AI", "榜单"]);
    const real = await adapter.catalog({ category: "real-drama", page: 1, sort: "hot" });
    const labels = (real.genres ?? []).map((g) => g.label);
    expect(labels[0]).toBe("全部");
    expect(labels).toContain("甜宠");
    expect(labels).not.toContain("漫剧");
    expect(labels).not.toContain("AI");
  });

  it("与真实红果对齐：不声明假排序，新剧榜按最新倒序", async () => {
    expect(adapter.sorts()).toEqual([]);
    const latest = await adapter.catalog({ category: "rank", genre: "new-drama", page: 1, sort: "hot" });
    expect(latest.items[0]?.id).toBe("12");
  });

  it("首次公开日期表覆盖上新日历剧目", () => {
    expect(FIXED_RELEASE_DATES["2"]).toBe("2026-11-22");
    expect(FIXED_RELEASE_DATES["11"]).toBe("2026-11-21");
  });

  it("取链选择策略与固定档位联动", async () => {
    const link = await adapter.playLink("2", 1, "auto");
    const picked = selectVariant(link.variants, "720P");
    expect(picked.variant?.quality).toBe("720P");
  });
});
