import type { PlayLinkResponse } from "@/lib/play-link";
import type { QualityVariant } from "@/lib/source/types";

export interface CastSupport {
  airplay: boolean;
  remotePlayback: boolean;
}

export type CastConnectionState = "disconnected" | "connecting" | "connected";

export type CastTarget =
  | { kind: "none" }
  | { kind: "direct"; url: string; quality: string; codec: string }
  | { kind: "plaintext-fallback"; url: string; variant: QualityVariant; reason: "encrypted" | "soft" }
  | { kind: "encrypted-only" };

type WebKitVideoElement = HTMLVideoElement & {
  webkitShowPlaybackTargetPicker?: () => void;
  webkitCurrentPlaybackTargetIsWireless?: boolean;
  remote?: RemotePlayback;
};

const QUALITY_RANK: Record<string, number> = {
  "1080P": 5,
  "720P": 4,
  "540P": 3,
  "480P": 2,
  "360P": 1,
};

/** 将相对媒体地址（如固定测试数据 /test-media/...）补全为绝对 URL */
export function toAbsoluteMediaUrl(url: string, origin?: string): string {
  if (!url) return "";
  if (/^https?:\/\//i.test(url)) return url;
  const base = origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  if (!base) return url;
  try {
    return new URL(url, base).toString();
  } catch {
    return url;
  }
}

/** 探测当前浏览器 <video> 支持的原生投屏能力（AirPlay / W3C RemotePlayback） */
export function detectCastSupport(video: HTMLVideoElement | null): CastSupport {
  if (!video) return { airplay: false, remotePlayback: false };
  const v = video as WebKitVideoElement;
  return {
    airplay: typeof v.webkitShowPlaybackTargetPicker === "function",
    remotePlayback: typeof v.remote?.prompt === "function",
  };
}

/** 分析当前集的可投屏形态：明文直链 / 需切换明文档 / 纯加密仅支持系统镜像 */
export function resolveCastTarget(
  link: PlayLinkResponse | null,
  useSoft: boolean,
  origin?: string,
): CastTarget {
  if (!link || !link.url || link.unplayable) return { kind: "none" };
  if (!link.encrypted && !useSoft) {
    return {
      kind: "direct",
      url: toAbsoluteMediaUrl(link.url, origin),
      quality: link.quality,
      codec: link.codec,
    };
  }

  const plaintext = (link.variants ?? [])
    .filter((v) => v.url && !v.encrypted && v.codec !== "bytevc2")
    .sort((a, b) => {
      const qr = (QUALITY_RANK[b.quality] ?? 0) - (QUALITY_RANK[a.quality] ?? 0);
      if (qr !== 0) return qr;
      if (a.codec === b.codec) return 0;
      return a.codec === "h264" ? -1 : 1;
    });

  const best = plaintext[0];
  if (best) {
    return {
      kind: "plaintext-fallback",
      url: toAbsoluteMediaUrl(best.url, origin),
      variant: best,
      reason: link.encrypted ? "encrypted" : "soft",
    };
  }

  if (!link.encrypted) {
    return {
      kind: "direct",
      url: toAbsoluteMediaUrl(link.url, origin),
      quality: link.quality,
      codec: link.codec,
    };
  }

  return { kind: "encrypted-only" };
}

/** 触发原生无线投屏设备选择器（优先 AirPlay，其次 W3C RemotePlayback） */
export async function triggerNativeCast(
  video: HTMLVideoElement,
  support: CastSupport,
): Promise<{ ok: true; method: "airplay" | "remote" } | { ok: false; cancelled?: boolean; message: string }> {
  const v = video as WebKitVideoElement;
  if (support.airplay && typeof v.webkitShowPlaybackTargetPicker === "function") {
    try {
      v.webkitShowPlaybackTargetPicker();
      return { ok: true, method: "airplay" };
    } catch {
      return { ok: false, message: "暂无法拉起 AirPlay 设备列表，可使用下方直链或系统屏幕镜像" };
    }
  }
  if (support.remotePlayback && v.remote && typeof v.remote.prompt === "function") {
    try {
      await v.remote.prompt();
      return { ok: true, method: "remote" };
    } catch (err) {
      const name = err && typeof err === "object" ? (err as { name?: string }).name : "";
      if (name === "NotAllowedError" || name === "AbortError") {
        return { ok: false, cancelled: true, message: "已取消投屏" };
      }
      if (name === "NotFoundError") {
        return {
          ok: false,
          message: "未发现支持无线投屏的电视设备，国产电视建议使用下方直链或系统屏幕镜像",
        };
      }
      if (name === "NotSupportedError" || name === "InvalidStateError") {
        return {
          ok: false,
          message: "当前视频流或浏览器暂不支持网页直连投屏，请使用下方直链或系统屏幕镜像",
        };
      }
      return { ok: false, message: "暂无法发起无线投屏，请使用下方直链或系统屏幕镜像" };
    }
  }
  return { ok: false, message: "当前浏览器不支持网页直连投屏，请使用下方直链或系统屏幕镜像" };
}

/** 订阅原生投屏连接态变化（AirPlay 无线目标 + RemotePlayback 状态） */
export function subscribeCastState(
  video: HTMLVideoElement,
  onChange: (state: CastConnectionState) => void,
): () => void {
  const v = video as WebKitVideoElement;
  const compute = (): CastConnectionState => {
    if (v.webkitCurrentPlaybackTargetIsWireless) return "connected";
    const rs = v.remote?.state;
    if (rs === "connected") return "connected";
    if (rs === "connecting") return "connecting";
    return "disconnected";
  };

  const sync = () => onChange(compute());
  sync();

  v.addEventListener("webkitcurrentplaybacktargetiswirelesschanged", sync);
  const remote = v.remote;
  if (remote && typeof remote.addEventListener === "function") {
    remote.addEventListener("connecting", sync);
    remote.addEventListener("connect", sync);
    remote.addEventListener("disconnect", sync);
  }

  return () => {
    v.removeEventListener("webkitcurrentplaybacktargetiswirelesschanged", sync);
    if (remote && typeof remote.removeEventListener === "function") {
      remote.removeEventListener("connecting", sync);
      remote.removeEventListener("connect", sync);
      remote.removeEventListener("disconnect", sync);
    }
  };
}

/** 复制文本到剪贴板（Clipboard API 不可用时回退 textarea 方案） */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* 回退到 execCommand */
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
