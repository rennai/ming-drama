import { isPlayableVariant, type QualityVariant } from "./source/types";

/**
 * 清晰度选择策略（design.md §5.6）：
 *  - auto：1080P → 720P → 其余档位逐档回退
 *  - 1080P / 720P：锁定该档位，缺档时逐档回退
 *  - h264（老电脑）：只用 H.264 档
 * 「浏览器可用」= 不是 ByteVC2，且要么明文、要么带内容密钥（带密钥的由浏览器解密后播放，行为规格 §13）。
 * ByteVC2 档无浏览器方案，仅当与可用档位并列出现在 variants 里供提示用。
 */
export type QualityMode = "auto" | "1080P" | "720P" | "h264";

const ORDER: QualityVariant["quality"][] = ["1080P", "720P", "540P", "480P", "360P"];
const SOFT_AUTO_ORDER: QualityVariant["quality"][] = ["720P", "540P", "1080P", "480P", "360P"];

export interface SelectVariantOptions {
  /** 浏览器是否支持原生 HEVC 硬解（false 时 auto 档优先 720P 以降低软解体积与 CPU 开销） */
  nativeHevc?: boolean;
}

export interface SelectionResult {
  variant: QualityVariant | null;
  /** 是否发生回退（auto 找不到首选档等） */
  degraded: boolean;
}

export function selectVariant(
  variants: QualityVariant[],
  mode: string,
  opts?: SelectVariantOptions,
): SelectionResult {
  const playable = variants.filter(isPlayableVariant);
  const h264 = playable.filter((v) => v.codec === "h264");
  const prefer = mode === "h264" ? h264 : playable;
  if (mode === "h264") {
    // 老电脑模式：H.264 档从高到低
    for (const q of ORDER) {
      const hit = h264.find((v) => v.quality === q);
      if (hit) return { variant: hit, degraded: false };
    }
    return { variant: h264[0] ?? null, degraded: h264.length > 0 };
  }
  if (mode === "auto" && opts?.nativeHevc === false) {
    // 不支持原生 HEVC 时：若有高画质 H.264 优先原生硬解，否则软件解码默认优先 720P
    for (const q of ["1080P", "720P"] as const) {
      const hit = h264.find((v) => v.quality === q);
      if (hit) return { variant: hit, degraded: false };
    }
    for (const q of SOFT_AUTO_ORDER) {
      const hit = prefer.find((v) => v.quality === q);
      if (hit) return { variant: hit, degraded: false };
    }
  }
  if (ORDER.includes(mode as QualityVariant["quality"])) {
    const exact = prefer.find((v) => v.quality === mode);
    if (exact) return { variant: exact, degraded: false };
  }
  // auto 与缺档回退：从高到低逐档
  for (const q of ORDER) {
    const hit = prefer.find((v) => v.quality === q);
    if (hit) return { variant: hit, degraded: mode !== "auto" };
  }
  const any = playable[0];
  return { variant: any ?? null, degraded: true };
}
