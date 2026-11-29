import { describe, expect, it } from "vitest";
import { canPlayHevc, pickDecoder } from "@/lib/media/hevc";

/** 浏览器能否原生解 HEVC 的探测，以及某一档该用哪种解码（行为规格 docs/source-spec.md §14） */

/** 假的 canPlayType：只有列出的编码串答「能播」 */
const probe = (supported: string[]) => {
  const asked: string[] = [];
  return {
    asked,
    video: {
      canPlayType(type: string) {
        asked.push(type);
        return supported.some((codec) => type === `video/mp4; codecs="${codec}"`) ? "probably" : "";
      },
    },
  };
};

describe("原生 HEVC 探测", () => {
  it("浏览器认其中任一种 HEVC 写法就算能原生播", () => {
    // Chrome 上只写 hvc1 会答「不行」，要带完整的档次与级别——所以几种写法都要问到
    expect(canPlayHevc(probe(["hvc1.1.6.L93.B0"]).video)).toBe(true);
    expect(canPlayHevc(probe(["hev1.1.60.L186.0"]).video)).toBe(true);
    expect(canPlayHevc(probe(["hvc1"]).video)).toBe(true);
    expect(canPlayHevc(probe(["avc1.640028"]).video)).toBe(false);
    expect(canPlayHevc(probe([]).video)).toBe(false);
    // 「可能能播」也算
    const maybe = { canPlayType: (type: string) => (type.includes("hev1") ? "maybe" : "") };
    expect(canPlayHevc(maybe)).toBe(true);
  });

  it("问到一种能播的就不再往下问", () => {
    const { asked, video } = probe(["hvc1.1.6.L93.B0"]);
    expect(canPlayHevc(video)).toBe(true);
    expect(asked).toHaveLength(1);
  });
});

describe("某一档用哪种解码", () => {
  it("H.264 一律原生；HEVC 看浏览器能不能原生解", () => {
    expect(pickDecoder("h264", false)).toBe("native");
    expect(pickDecoder("hevc", false)).toBe("soft");
    expect(pickDecoder("hevc", true)).toBe("native");
  });

  it("还没取到链（没有编码信息）时按原生算，不提前走软解", () => {
    expect(pickDecoder(undefined, false)).toBe("native");
    expect(pickDecoder("", false)).toBe("native");
  });
});
