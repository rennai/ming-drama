"use client";

import type * as Libmedia from "@libmedia/avplayer";
import type { MediaControls, MediaEvents } from "./media-controls";

/**
 * 软解播放：浏览器原生解不了 HEVC 时，用 @libmedia/avplayer 在页面里解码（行为规格 docs/source-spec.md §14）。
 * 画面与声音由库写进一个 MediaStream，再交给原来的 <video> 显示；对外给出与 <video> 同形状的控制面。
 * 库的时间单位是毫秒（整数），这里统一换成秒。
 */

/** 库的类（按它的类型定义取构造函数的形状） */
type AVPlayerClass = typeof Libmedia.default;
type AVPlayerOptions = ConstructorParameters<AVPlayerClass>[0];

/** 把库加载进来的方式。页面在运行时按地址加载原样摆放的那份；测试里可以换成假的 */
export type LoadSoftLibrary = () => Promise<unknown>;

export interface SoftPlayerSetup {
  video: HTMLVideoElement;
  /** 要播的文件，整个在内存里（解密后的，或取回来的明文） */
  file: Blob;
  /**
   * wasm 解码器的基址。必须是完整地址：库在 Worker 里取文件，Worker 解析不了相对地址。
   * 入口文件里带着解码器的内容指纹时，实际用的是 `<基址>/v/<指纹>`（见下面 startSoftPlayer）。
   */
  wasmBaseUrl: string;
  events: MediaEvents;
  signal?: AbortSignal;
}

/**
 * 页面用的加载方式：库不进应用的包（打包后它找不到自己的分片、Worker 起不来），
 * 而是 dev/build 时原样拷到 /software/avplayer/lib（scripts/stage-soft-player.mjs），运行时按完整地址加载。
 *
 * 加载的是稳定入口 lib/entry.js（由摆放脚本生成，很小）：它转发库的全部导出，并带上两个内容指纹。
 * 库的真实文件走带指纹的地址 /software/avplayer/v/<指纹>/…，由 next.config.ts 指回真实文件并加上永久缓存头——
 * 内容不变地址就不变，浏览器只在第一次或更新后下载；入口本身每次向服务器确认一下有没有变。
 */
/** 入口的地址：从站点根目录起算（播放页在 /play/<剧>/<集> 下面，相对地址会落错地方） */
export const stagedSoftLibraryUrl = (baseUri: string): string => new URL("/software/avplayer/lib/entry.js", baseUri).href;

export const loadStagedSoftLibrary: LoadSoftLibrary = async () => {
  const url = stagedSoftLibraryUrl(document.baseURI);
  // webpackIgnore：让打包工具原样保留这条导入、不去解析它（Next 文档「Lazy Loading → Magic Comments」）
  return import(/* webpackIgnore: true */ url);
};

/** 库的事件名（与它导出的 Events 常量一致，这里写成字面量免得多一次依赖） */
const EVENT_PLAYING = "playing";
const EVENT_PLAYED = "played";
const EVENT_PAUSED = "paused";
const EVENT_ENDED = "ended";
const EVENT_ERROR = "error";
const EVENT_TIME = "time";

const toSeconds = (milliseconds: bigint): number => Number(milliseconds) / 1000;
const toMilliseconds = (seconds: number): bigint => BigInt(Math.max(0, Math.round(seconds * 1000)));

/** 事件回调的参数形态各异，这里只关心能把同一个函数原样交给 on 和 off */
type Listener = (...args: never[]) => void;

// 同一画面换集时等旧实例释放 Worker。即使库的 destroy 卡死，也不能永久阻塞后续集。
const releasing = new WeakMap<HTMLVideoElement, Promise<void>>();
const RELEASE_TIMEOUT_MS = 3000;

async function releasePlayer(player: Libmedia.default) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      player.destroy(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, RELEASE_TIMEOUT_MS);
      }),
    ]);
  } catch {
    // 旧实例已解除绑定，释放异常不影响下一次启动。
  } finally {
    clearTimeout(timer);
  }
}

// 动态 import 和 AVPlayer.load 都不接受 signal，不能等它们返回后再检查取消。
async function abortable<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([operation, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** 启动软解并载入文件；返回控制面。失败时抛错，调用方负责提示 */
export async function startSoftPlayer(setup: SoftPlayerSetup, load: LoadSoftLibrary = loadStagedSoftLibrary): Promise<MediaControls> {
  const { video, file, wasmBaseUrl, events, signal } = setup;
  const throwIfAborted = () => {
    if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
  };
  throwIfAborted();
  // 用到时才加载库（约 600 KB 的主文件加按需的分片）：原生能播的浏览器完全不用下载它
  const loaded = (await abortable(load(), signal)) as {
    default: new (options: AVPlayerOptions) => Libmedia.default;
    /** 解码器文件的内容指纹（稳定入口里带着；直接加载库本身时没有） */
    wasmRevision?: string;
  };
  const previous = releasing.get(video);
  if (previous) await abortable(previous, signal);
  throwIfAborted();
  const AVPlayer = loaded.default;
  if (typeof AVPlayer !== "function") throw new Error("软解库没有加载出来");
  // 解码器走带指纹的地址：内容不变地址不变，浏览器可以一直缓存（见文件头「页面用的加载方式」）。
  // 指纹必须是摆放脚本写出的 16 位十六进制；不是就当没有（不把来路不明的字串拼进地址）
  const revision = typeof loaded.wasmRevision === "string" && /^[0-9a-f]{16}$/.test(loaded.wasmRevision) ? loaded.wasmRevision : null;
  const wasmBase = revision ? `${wasmBaseUrl}/v/${revision}` : wasmBaseUrl;
  const stream = new MediaStream();
  const player = new AVPlayer({
    container: stream,
    wasmBaseUrl: wasmBase,
    // 纯软解：不用硬解、不走 WebCodecs 与 WebGPU，也不让库退回 MSE（浏览器不认这个编码才走到这里）。
    // 单线程的 Worker（SIMD 版 wasm），不需要跨域隔离响应头
    enableWorker: true,
    enableHardware: false,
    enableWebCodecs: false,
    enableWebGPU: false,
    checkUseMSE: () => false,
  });
  video.srcObject = stream;
  // 流里还没有轨道时 play() 的 Promise 不会返回，所以不等它；若因未解锁被拒则降级静音并通知页面提示
  const initPlay = video.play();
  if (initPlay && typeof initPlay.catch === "function") {
    initPlay.catch((err: unknown) => {
      if (video.srcObject !== stream || signal?.aborted) return;
      const name = err && typeof err === "object" ? (err as { name?: string }).name : "";
      if (name === "NotAllowedError" && !video.muted) {
        video.muted = true;
        events.autoplayMuted?.();
        const mutedPlay = video.play();
        if (mutedPlay && typeof mutedPlay.catch === "function") mutedPlay.catch(() => {});
      }
    });
  }

  const listeners: Array<[string, Listener]> = [
    [EVENT_PLAYING, () => events.play?.()],
    [EVENT_PLAYED, () => events.play?.()],
    [EVENT_PAUSED, () => events.pause?.()],
    [EVENT_ENDED, () => events.end?.()],
    [EVENT_ERROR, (error: unknown) => events.error?.(error instanceof Error ? error.message : String(error))],
    [EVENT_TIME, (pts: bigint) => events.time?.(toSeconds(pts))],
  ];
  if (events.firstFrame) listeners.push(["firstVideoRendered", events.firstFrame]);
  for (const [name, listener] of listeners) player.on(name, listener);

  let destroyed = false;
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    signal?.removeEventListener("abort", destroy);
    for (const [name, listener] of listeners) player.off(name, listener);
    if (video.srcObject === stream) video.srcObject = null;
    releasing.set(video, releasePlayer(player));
  };
  signal?.addEventListener("abort", destroy, { once: true });

  // 对库的操作排成一条队，后一个等前一个做完。
  // 实测（2026-11-26）：跳转还没完成就起播，播放会从头开始、起播的 Promise 也不返回；先等跳转完成再起播则一切正常。
  // 「回到上次看到的位置」正是这样连着发生的两步
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(() => {
      if (destroyed) throw new DOMException("Aborted", "AbortError");
      return job();
    });
    queue = run.catch(() => {});
    return run;
  };

  const controls: MediaControls = {
    play: () =>
      enqueue(async () => {
        await player.play();
        if (destroyed) return;
        const maybe = player as unknown as {
          isSuspended?: () => boolean;
          resume?: () => Promise<void>;
        };
        if (typeof maybe.isSuspended === "function" && maybe.isSuspended()) {
          try {
            await maybe.resume?.();
          } catch {
            /* ignore */
          }
          if (!destroyed && maybe.isSuspended()) {
            events.autoplayMuted?.();
          }
        }
      }),
    pause: () => enqueue(() => player.pause()),
    get currentTime() {
      return toSeconds(player.currentTime);
    },
    set currentTime(seconds: number) {
      void enqueue(() => player.seek(toMilliseconds(seconds)));
    },
    get duration() {
      return toSeconds(player.getDuration());
    },
    get playbackRate() {
      return player.getPlaybackRate();
    },
    set playbackRate(rate: number) {
      player.setPlaybackRate(rate);
    },
    get volume() {
      return player.getVolume();
    },
    set volume(volume: number) {
      player.setVolume(volume);
    },
    resumeAudio: async () => {
      const maybe = player as unknown as { resume?: () => Promise<void> };
      if (typeof maybe.resume === "function") {
        try {
          await maybe.resume();
        } catch {
          /* ignore */
        }
      }
      if (destroyed || video.srcObject !== stream) return;
      video.muted = false;
      if (video.paused) {
        const p = video.play();
        if (p && typeof p.catch === "function") await p.catch(() => {});
      }
    },
    isAudioSuspended: () => {
      const maybe = player as unknown as { isSuspended?: () => boolean };
      return Boolean((typeof maybe.isSuspended === "function" && maybe.isSuspended()) || video.muted);
    },
    destroy,
  };

  try {
    const source = new File([file], "episode.mp4", { type: "video/mp4" });
    await abortable(player.load(source, { ext: "mp4", isLive: false }), signal);
    throwIfAborted();
    // load 内部已经发完 loaded 事件，此时补报时长和控制面。
    events.ready?.(controls);
    return controls;
  } catch (error) {
    destroy();
    throw error;
  }
}
