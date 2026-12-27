import { startSoftPlayer } from "@/lib/media/soft-player";
import type { MediaControls, MediaEvents } from "@/lib/media/media-controls";

const DOWNLOAD_MS = 60_000;
const START_MS = 15_000;

interface TvSoftPlayback {
  video: HTMLVideoElement;
  src: string;
  file: Blob | null;
  wantsPlay: () => boolean;
  loading: (message: string) => void;
  release: (media: MediaControls) => void;
  events: MediaEvents;
}

/** 每次切源独立计时。首帧前失败只重试当前集一次，已拿到的文件不重复下载。 */
export function startTvSoftPlayback(options: TvSoftPlayback): () => void {
  const { video, src, events, wantsPlay, loading, release } = options;
  let file = options.file;
  let cancel: () => void;

  async function attempt(retry: boolean) {
    const controller = new AbortController();
    const { signal } = controller;
    let media: MediaControls | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rendered = false;

    const clearTimer = () => {
      clearTimeout(timer);
      timer = undefined;
    };

    const stop = () => {
      if (signal.aborted) return;
      clearTimer();
      if (media) release(media);
      controller.abort();
    };
    cancel = stop;

    const fail = (message: string) => {
      if (signal.aborted) return;
      stop();
      if (!retry && !rendered) {
        void attempt(true);
      } else {
        events.error?.(message);
      }
    };

    const waitFor = (stage: string, ms: number) => {
      clearTimer();
      loading(`${retry ? "正在重试，" : ""}${stage}…`);
      timer = setTimeout(() => {
        timer = undefined;
        // 等待首帧时，用户可能已用遥控器暂停。
        if (media && !wantsPlay()) {
          loading("");
          return;
        }
        fail(`${stage}超时`);
      }, ms);
    };

    const waitForFrame = () => {
      // playing 和 played 可能重复上报，不能反复延长等待时间。
      if (!rendered && wantsPlay() && timer === undefined) waitFor("等待首帧", START_MS);
    };

    try {
      if (!file) {
        waitFor("下载视频", DOWNLOAD_MS);
        const response = await fetch(src, {
          signal,
          referrerPolicy: "no-referrer",
          credentials: "omit",
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        if (signal.aborted) return;
        file = blob;
      }
      waitFor("初始化软解解码器", START_MS);
      const controls = await startSoftPlayer({
        video,
        file,
        wasmBaseUrl: `${window.location.origin}/software/avplayer`,
        signal,
        events: {
          ...events,
          ready: (controls) => {
            media = controls;
            events.ready?.(controls);
          },
          play: () => {
            waitForFrame();
            events.play?.();
          },
          firstFrame: () => {
            rendered = true;
            clearTimer();
            loading("");
            events.firstFrame?.();
          },
          end: () => {
            if (rendered) events.end?.();
            else fail("视频结束前未能输出画面");
          },
          pause: () => {
            if (media && !wantsPlay()) {
              clearTimer();
              loading("");
            }
            events.pause?.();
          },
          error: (message) => fail(`解码失败：${message}`),
        },
      });
      if (signal.aborted) return;
      clearTimer();
      if (!wantsPlay()) {
        loading("");
        return;
      }
      waitForFrame();
      await controls.play();
      if (!signal.aborted && controls.isAudioSuspended?.()) events.autoplayMuted?.();
    } catch (error) {
      if (signal.aborted) return;
      if (media && (!wantsPlay() || (error instanceof Error && error.name === "NotAllowedError"))) {
        clearTimer();
        loading("");
        events.pause?.();
        return;
      }
      const reason = error instanceof Error ? error.message : String(error);
      fail(`${file ? "软解启动" : "视频下载"}失败：${reason}`);
    }
  }

  void attempt(false);
  return () => cancel();
}
