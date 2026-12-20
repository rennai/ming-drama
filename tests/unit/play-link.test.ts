import { describe, expect, it } from "vitest";
import { shapePlayLink } from "@/lib/play-link";
import type { PlayLinkResult, QualityVariant } from "@/lib/source/types";

/** 取链接口的选档（行为规格 §13.5）：带密钥的加密档照常返回，密钥随地址交给浏览器 */

const KEY = "ca7de25fdfa1a3f5307f11e2fec9ff9e";
const CDN = "https://v95-reading-video.qznovelvod.com/a.mp4";

const variant = (quality: QualityVariant["quality"], extra: Partial<QualityVariant> = {}): QualityVariant => ({
  quality,
  codec: "hevc",
  width: 0,
  height: 0,
  encrypted: true,
  key: KEY,
  url: `${CDN}?${quality}`,
  ...extra,
});

/** 签名库线路的取链结果：三条加密档（1080P、720P 带密钥，480P 没密钥） */
const encrypted: PlayLinkResult = {
  url: `${CDN}?1080P`,
  quality: "1080P",
  codec: "hevc",
  variants: [variant("1080P"), variant("720P"), variant("480P", { key: undefined })],
};

/** 官网线路的取链结果：一条明文 360P */
const plain: PlayLinkResult = {
  url: `${CDN}?360P`,
  quality: "360P",
  codec: "h264",
  variants: [variant("360P", { codec: "h264", encrypted: false, key: undefined })],
};

describe("取链接口选档", () => {
  it("加密档带密钥：自动取最高档，密钥随地址返回；没密钥的加密档不返回", () => {
    const shaped = shapePlayLink(encrypted, "auto");
    expect(shaped.ok).toBe(true);
    if (!shaped.ok) return;
    expect(shaped.body).toEqual({
      url: `${CDN}?1080P`,
      quality: "1080P",
      codec: "hevc",
      encrypted: true,
      key: KEY,
      degraded: false,
      variants: [variant("1080P"), variant("720P")],
    });
  });

  it("软解设备（nativeHevc=false）：auto 优先选 720P 加密档", () => {
    const shaped = shapePlayLink(encrypted, "auto", { nativeHevc: false });
    expect(shaped.ok && shaped.body).toMatchObject({
      url: `${CDN}?720P`,
      quality: "720P",
      codec: "hevc",
      encrypted: true,
      key: KEY,
      degraded: false,
    });
  });

  it("固定清晰度：选对应的那一档；缺档时退到别的档并标记 degraded", () => {
    const exact = shapePlayLink(encrypted, "720P");
    expect(exact.ok && exact.body).toMatchObject({ url: `${CDN}?720P`, encrypted: true, key: KEY, degraded: false });
    // 480P 没密钥，播不了：退到更高的 1080P
    const fallback = shapePlayLink(encrypted, "480P");
    expect(fallback.ok && fallback.body).toMatchObject({ url: `${CDN}?1080P`, degraded: true });
  });

  it("明文档：原样返回，不带 encrypted 与 key，浏览器直连", () => {
    const shaped = shapePlayLink(plain, "auto");
    expect(shaped.ok && shaped.body).toEqual({
      url: `${CDN}?360P`,
      quality: "360P",
      codec: "h264",
      encrypted: false,
      degraded: false,
      variants: plain.variants,
    });
  });

  it("没有档位信息时把主地址当作唯一的明文档", () => {
    const shaped = shapePlayLink({ url: CDN, quality: "540P", codec: "h264", variants: [] }, "1080P");
    expect(shaped.ok && shaped.body).toMatchObject({ url: CDN, quality: "540P", codec: "h264", encrypted: false, degraded: true });
    expect(shaped.ok && shaped.body.variants).toEqual([expect.objectContaining({ quality: "540P", url: CDN })]);
  });

  it("一个能用的档位都没有（只剩没密钥的加密流或 ByteVC2）时如实说明，不给地址", () => {
    const onlyBytevc2: PlayLinkResult = { ...encrypted, variants: [variant("1080P", { codec: "bytevc2" })] };
    expect(shapePlayLink(onlyBytevc2, "auto")).toEqual({ ok: false, reason: expect.stringContaining("ByteVC2") });
    expect(shapePlayLink(encrypted, "480P").ok).toBe(true); // 对照：有别的档位时照常回退
  });

  it("取源层已判定播不了：原因原样带出", () => {
    const unplayable: PlayLinkResult = {
      url: "",
      quality: "auto",
      codec: "",
      variants: [],
      unplayable: true,
      unplayableReason: "此集仅提供 ByteVC2 编码流",
    };
    expect(shapePlayLink(unplayable, "auto")).toEqual({ ok: false, reason: "此集仅提供 ByteVC2 编码流" });
    expect(shapePlayLink({ url: "", quality: "auto", codec: "", variants: [] }, "auto")).toEqual({
      ok: false,
      reason: "该集无法在浏览器播放",
    });
  });
});
