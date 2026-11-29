/**
 * 浏览器能不能原生解 HEVC，以及某一档该用哪种解码方式（行为规格 docs/source-spec.md §14）。
 */

/** 问浏览器「能不能播」时用的编码串。只写 hvc1 的话 Chrome 会答「不行」，要带上真实的档次与级别 */
const HEVC_CODECS = [
  "hvc1.1.6.L93.B0", // 本站 1080P 流的实际编码串
  "hev1.1.6.L93.B0",
  "hvc1.1.60.L186.0",
  "hev1.1.60.L186.0",
  "hvc1",
  "hev1",
];

/** 浏览器是否原生支持播放 HEVC（H.265）的 MP4 */
export function canPlayHevc(video: { canPlayType(type: string): string }): boolean {
  return HEVC_CODECS.some((codec) => video.canPlayType(`video/mp4; codecs="${codec}"`) !== "");
}

export type DecoderKind = "native" | "soft";

/**
 * 某一档用哪种解码方式：H.264 各家浏览器都能原生解；HEVC 在原生解不了的浏览器上走软解。
 * ByteVC2 没有任何浏览器方案，不会走到这里（取链接口已把它挡在外面）。
 */
export function pickDecoder(codec: string | undefined, nativeHevc: boolean): DecoderKind {
  return codec === "hevc" && !nativeHevc ? "soft" : "native";
}
