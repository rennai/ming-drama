import { describe, expect, it } from "vitest";
import { validateFallbackMedia } from "@/lib/source/hongguo/series";

/** 官网公开兜底接口的媒体地址校验（行为规格 §6.1-兜底） */
describe("官网公开兜底媒体地址校验", () => {
  it("放行三家公网 CDN 的 https 明文直链", () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    expect(validateFallbackMedia("https://v26-qznovelvod.qznovelvod.com/video/360p.mp4", future)).toBe(true);
    expect(validateFallbackMedia("https://a.fqnovelvod.com/x.mp4", future)).toBe(true);
    expect(validateFallbackMedia("https://media.douyinvod.com/y.mp4", undefined)).toBe(true);
  });

  it("拒绝非 https、带 userinfo、非白名单主机", () => {
    expect(validateFallbackMedia("http://v.qznovelvod.com/x.mp4")).toBe(false);
    expect(validateFallbackMedia("https://user:pass@v.qznovelvod.com/x.mp4")).toBe(false);
    expect(validateFallbackMedia("https://evil.example.com/x.mp4")).toBe(false);
    expect(validateFallbackMedia("https://qznovelvod.com.evil.com/x.mp4")).toBe(false);
    expect(validateFallbackMedia("不是URL")).toBe(false);
  });

  it("url_expire 已过期（留 5 秒余量）按拒绝", () => {
    const past = Math.floor(Date.now() / 1000) - 10;
    const soon = Math.floor((Date.now() + 2000) / 1000); // 2 秒后过期 → 5 秒余量内 → 拒绝
    const ok = Math.floor((Date.now() + 10_000) / 1000);
    expect(validateFallbackMedia("https://v.qznovelvod.com/x.mp4", past)).toBe(false);
    expect(validateFallbackMedia("https://v.qznovelvod.com/x.mp4", soon)).toBe(false);
    expect(validateFallbackMedia("https://v.qznovelvod.com/x.mp4", ok)).toBe(true);
    expect(validateFallbackMedia("https://v.qznovelvod.com/x.mp4", 0)).toBe(true); // 无过期字段=放行
  });
});
