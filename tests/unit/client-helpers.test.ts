import { describe, expect, it } from "vitest";

import { routeId, withSource } from "@/lib/client";

/** 站内地址带来源、路由参数里的剧号还原（非首个来源的详情/播放链路） */
describe("地址上的来源与剧号", () => {
  it("首个来源（红果）或不带来源时地址原样返回", () => {
    expect(withSource("/series/2", "hongguo")).toBe("/series/2");
    expect(withSource("/series/2", undefined)).toBe("/series/2");
    expect(withSource("/series/2", null)).toBe("/series/2");
    expect(withSource("/play/2/62", "")).toBe("/play/2/62");
  });

  it("其他来源带 ?source=，已有查询串时用 & 接上", () => {
    expect(withSource("/series/41000527836", "hema")).toBe("/series/41000527836?source=hema");
    // 地址上已有查询串时用 & 接上（借目录接口的真实参数做例子）
    expect(withSource("/api/catalog?category=都市&page=2", "xifan")).toBe(
      "/api/catalog?category=都市&page=2&source=xifan",
    );
    expect(withSource("/series/1", "custom:a b")).toBe("/series/1?source=custom%3Aa%20b");
  });

  it("路由参数里的剧号还原编码（西饭剧号的冒号会变成 %3A）", () => {
    expect(routeId("huabo%3AhbEpisodes0000000000000000001221")).toBe(
      "huabo:hbEpisodes0000000000000000001221",
    );
    expect(routeId("41000527836")).toBe("41000527836");
    expect(routeId(["qingting%3A100724"])).toBe("qingting:100724");
  });

  it("剧号为空或不是合法编码时不抛错", () => {
    expect(routeId(undefined)).toBe("");
    expect(routeId("100%")).toBe("100%");
  });
});
