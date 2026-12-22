import type { PlayLinkResponse } from "@/lib/play-link";

type VideoSize = Pick<HTMLVideoElement, "videoWidth" | "videoHeight">;
type LinkSizeSource = Pick<PlayLinkResponse, "url" | "quality" | "codec" | "variants">;
type OrientWithLock = ScreenOrientation & {
  lock?: (orientation: "landscape" | "portrait" | "any") => Promise<void>;
};

/** 判定当前播放视频是否为横屏（优先取已就绪 <video> 渲染尺寸，回退到当前档位元信息） */
export function isLandscapeVideo(video: VideoSize | null, link: LinkSizeSource | null): boolean {
  if (video && video.videoWidth > 0 && video.videoHeight > 0) {
    return video.videoWidth > video.videoHeight;
  }
  const matched =
    link?.variants.find((v) => v.url === link.url) ??
    link?.variants.find((v) => v.quality === link.quality && v.codec === link.codec);
  return Boolean(matched && matched.width > 0 && matched.height > 0 && matched.width > matched.height);
}

/** 尝试将屏幕方向锁定为横屏（仅支持 Screen Orientation API 且已进入全屏的移动浏览器生效） */
export function lockScreenLandscape(): Promise<boolean> {
  if (typeof screen === "undefined") return Promise.resolve(false);
  const lock = (screen.orientation as OrientWithLock | undefined)?.lock;
  if (typeof lock !== "function") return Promise.resolve(false);
  return lock.call(screen.orientation, "landscape").then(
    () => true,
    () => false,
  );
}

/** 释放屏幕方向锁定 */
export function unlockScreenOrientation(): void {
  if (typeof screen === "undefined") return;
  try {
    screen.orientation?.unlock?.();
  } catch {
    /* 部分浏览器在未锁定或非全屏下调用会抛错 */
  }
}
