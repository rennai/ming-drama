import { describe, expect, it } from "vitest";
import { selectVariant } from "@/lib/quality";
import type { QualityVariant } from "@/lib/source/types";

const v = (quality: string, codec: string, encrypted = false): QualityVariant => ({
  quality: quality as QualityVariant["quality"],
  codec: codec as QualityVariant["codec"],
  width: 0,
  height: 0,
  encrypted,
  url: `https://cdn.example.com/${quality}-${codec}.mp4`,
});

describe("清晰度选择策略（design.md §5.6）", () => {
  it("auto 从 1080P 起逐档回退", () => {
    const r = selectVariant([v("1080P", "h264"), v("720P", "h264")], "auto");
    expect(r.variant?.quality).toBe("1080P");
    expect(r.degraded).toBe(false);
  });

  it("auto 无 1080P 时回退 720P → 540P → 360P", () => {
    expect(selectVariant([v("720P", "h264")], "auto").variant?.quality).toBe("720P");
    expect(selectVariant([v("540P", "h264")], "auto").variant?.quality).toBe("540P");
    expect(selectVariant([v("360P", "h264")], "auto").variant?.quality).toBe("360P");
  });

  it("固定 720P / 540P 有该档则精确选中", () => {
    const r = selectVariant([v("1080P", "h264"), v("720P", "h264"), v("540P", "h264")], "720P");
    expect(r.variant?.quality).toBe("720P");
    expect(r.degraded).toBe(false);

    const r540 = selectVariant([v("1080P", "h264"), v("720P", "h264"), v("540P", "h264")], "540P");
    expect(r540.variant?.quality).toBe("540P");
    expect(r540.degraded).toBe(false);
  });

  it("固定 720P 缺档时回退并标记 degraded", () => {
    const r = selectVariant([v("1080P", "h264")], "720P");
    expect(r.variant?.quality).toBe("1080P");
    expect(r.degraded).toBe(true);
  });

  it("老电脑模式只用未加密 H.264", () => {
    const r = selectVariant([v("1080P", "hevc"), v("720P", "h264"), v("1080P", "h264", true)], "h264");
    expect(r.variant?.codec).toBe("h264");
    expect(r.variant?.quality).toBe("720P");
  });

  it("加密流被排除（本站不实现解密）", () => {
    const r = selectVariant([v("1080P", "h264", true), v("720P", "h264")], "auto");
    expect(r.variant?.quality).toBe("720P");
  });

  it("HEVC 可播档参与 auto 回退（浏览器原生不支持时由 WASM 兜底）", () => {
    const r = selectVariant([v("1080P", "hevc")], "auto");
    expect(r.variant?.codec).toBe("hevc");
  });

  it("仅剩 bytevc2/加密 → 无可播源", () => {
    expect(selectVariant([v("1080P", "bytevc2")], "auto").variant).toBeNull();
    expect(selectVariant([], "auto").variant).toBeNull();
  });

  it("软解设备（nativeHevc=false）：纯 HEVC 时 auto 优先 720P，显式 1080P 仍选 1080P", () => {
    const hevcOnly = [v("1080P", "hevc"), v("720P", "hevc"), v("540P", "hevc")];
    expect(selectVariant(hevcOnly, "auto", { nativeHevc: false })).toEqual({
      variant: hevcOnly[1],
      degraded: false,
    });
    expect(selectVariant(hevcOnly, "1080P", { nativeHevc: false })).toEqual({
      variant: hevcOnly[0],
      degraded: false,
    });
    // 仅有 1080P 时退到 1080P
    expect(selectVariant([v("1080P", "hevc")], "auto", { nativeHevc: false }).variant?.quality).toBe("1080P");
    // 有高画质 H.264 时优先硬解 H.264
    const mixed = [v("1080P", "h264"), v("720P", "hevc")];
    expect(selectVariant(mixed, "auto", { nativeHevc: false }).variant?.codec).toBe("h264");
  });
});
