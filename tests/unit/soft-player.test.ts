// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stagedSoftLibraryUrl, startSoftPlayer, type LoadSoftLibrary } from "@/lib/media/soft-player";
import type { MediaEvents } from "@/lib/media/media-controls";

/**
 * 软解封装（行为规格 docs/source-spec.md §14）：把 @libmedia/avplayer 包成与 <video> 同形状的控制面。
 * 库本身用假的替身注入，只钉封装这一层的行为：传了什么、事件怎么翻译、时间单位怎么换、操作怎么排队。
 */

/** 假的库：记下每次调用，能发事件，各操作可以被人手动卡住 */
class FakePlayer {
  static last: FakePlayer;
  calls: string[] = [];
  handlers = new Map<string, Set<(...args: never[]) => void>>();
  currentTime = 12_500n;
  duration = 66_600n;
  rate = 1;
  volume = 0.8;
  /** 卡住某个操作的开关（resolve 了才继续） */
  gates: Partial<Record<"seek" | "play" | "load", Promise<void>>> = {};
  failLoad: Error | null = null;
  constructor(public options: Record<string, unknown>) {
    FakePlayer.last = this;
  }
  on(name: string, listener: (...args: never[]) => void) {
    if (!this.handlers.has(name)) this.handlers.set(name, new Set());
    this.handlers.get(name)!.add(listener);
  }
  off(name: string, listener: (...args: never[]) => void) {
    this.handlers.get(name)?.delete(listener);
  }
  emit(name: string, ...args: unknown[]) {
    for (const listener of this.handlers.get(name) ?? []) (listener as (...a: unknown[]) => void)(...args);
  }
  async load(source: unknown, options: unknown) {
    this.calls.push("load");
    this.source = source;
    this.loadOptions = options;
    // 真库的 loaded 事件在 load 内部就发完了：这里照做
    this.emit("loaded");
    await this.gates.load;
    if (this.failLoad) throw this.failLoad;
  }
  source: unknown;
  loadOptions: unknown;
  async play() {
    this.calls.push("play");
    await this.gates.play;
  }
  async pause() {
    this.calls.push("pause");
  }
  async seek(timestamp: bigint) {
    this.calls.push(`seek:${timestamp}`);
    await this.gates.seek;
    this.currentTime = timestamp;
  }
  async destroy() {
    this.calls.push("destroy");
  }
  getDuration() {
    return this.duration;
  }
  getPlaybackRate() {
    return this.rate;
  }
  setPlaybackRate(rate: number) {
    this.calls.push(`rate:${rate}`);
    this.rate = rate;
  }
  getVolume() {
    return this.volume;
  }
  setVolume(volume: number) {
    this.calls.push(`volume:${volume}`);
    this.volume = volume;
  }
}

const loadFake: LoadSoftLibrary = async () => ({ default: FakePlayer });

let video: HTMLVideoElement;
let events: MediaEvents;
const setup = () => ({ video, file: new Blob([new Uint8Array(16)], { type: "video/mp4" }), wasmBaseUrl: "http://site.test/software/avplayer", events });

beforeEach(() => {
  // jsdom 没有这两样：按真实浏览器的行为补上
  vi.stubGlobal("MediaStream", class MediaStream {});
  HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
  video = document.createElement("video");
  document.body.appendChild(video);
  events = { ready: vi.fn(), time: vi.fn(), play: vi.fn(), pause: vi.fn(), end: vi.fn(), error: vi.fn() };
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("启动", () => {
  it("画面流交给 <video>；把文件对象与「点播 MP4」交给库；解码器基址原样传入；关掉硬解、WebCodecs、WebGPU 与 MSE 退路", async () => {
    const controls = await startSoftPlayer(setup(), loadFake);
    const player = FakePlayer.last;
    expect(video.srcObject).toBeInstanceOf(MediaStream);
    expect(video.play).toHaveBeenCalled();
    expect(player.options).toMatchObject({
      wasmBaseUrl: "http://site.test/software/avplayer",
      enableWorker: true,
      enableHardware: false,
      enableWebCodecs: false,
      enableWebGPU: false,
    });
    expect((player.options.container as MediaStream).constructor.name).toBe("MediaStream");
    expect((player.options.checkUseMSE as () => boolean)()).toBe(false);
    expect(player.source).toBeInstanceOf(File);
    expect((player.source as File).type).toBe("video/mp4");
    expect(player.loadOptions).toEqual({ ext: "mp4", isLive: false });
    expect(events.ready).toHaveBeenCalledTimes(1);
    expect(events.ready).toHaveBeenCalledWith(controls);
  });

  it("库加载失败、或加载出来的不是类：原样报错，不动 <video>", async () => {
    await expect(startSoftPlayer(setup(), async () => { throw new Error("网络断了"); })).rejects.toThrow("网络断了");
    await expect(startSoftPlayer(setup(), async () => ({}))).rejects.toThrow("软解库没有加载出来");
  });

  it("载入文件失败：收掉库、清掉画面流，再把错误抛出来", async () => {
    const failing: LoadSoftLibrary = async () => ({
      default: class extends FakePlayer {
        constructor(options: Record<string, unknown>) {
          super(options);
          this.failLoad = new Error("open stream failed");
        }
      },
    });
    await expect(startSoftPlayer(setup(), failing)).rejects.toThrow("open stream failed");
    expect(FakePlayer.last.calls).toContain("destroy");
    expect(video.srcObject).toBeNull();
    expect(events.ready).not.toHaveBeenCalled();
  });
});

describe("控制面（时间单位：对外是秒，库是毫秒）", () => {
  it("播放、暂停、倍速、音量都转给库；位置与时长从毫秒换成秒", async () => {
    const controls = await startSoftPlayer(setup(), loadFake);
    const player = FakePlayer.last;
    expect(controls.currentTime).toBe(12.5);
    expect(controls.duration).toBe(66.6);
    expect(controls.playbackRate).toBe(1);
    expect(controls.volume).toBe(0.8);
    await controls.play();
    await controls.pause();
    controls.playbackRate = 2;
    controls.volume = 0;
    await flush();
    expect(player.calls).toEqual(["load", "play", "pause", "rate:2", "volume:0"]);
    expect(player.currentTime).toBe(12_500n);
  });

  it("跳转：秒换成毫秒的整数；负数按 0 算", async () => {
    const controls = await startSoftPlayer(setup(), loadFake);
    controls.currentTime = 35.2;
    controls.currentTime = -3;
    await flush();
    expect(FakePlayer.last.calls.slice(1)).toEqual(["seek:35200", "seek:0"]);
    expect(FakePlayer.last.currentTime).toBe(0n);
  });

  it("操作排队：跳转还没完成时发起的播放要等它", async () => {
    const controls = await startSoftPlayer(setup(), loadFake);
    const player = FakePlayer.last;
    let release!: () => void;
    player.gates.seek = new Promise<void>((resolve) => (release = resolve));
    controls.currentTime = 35;
    const playing = controls.play();
    await flush();
    expect(player.calls).toEqual(["load", "seek:35000"]); // 播放在等跳转
    release();
    await playing;
    expect(player.calls).toEqual(["load", "seek:35000", "play"]);
    expect(player.currentTime).toBe(35_000n);
  });

  it("上一步失败不挡住下一步", async () => {
    const controls = await startSoftPlayer(setup(), loadFake);
    const player = FakePlayer.last;
    player.gates.seek = Promise.reject(new Error("seek failed"));
    controls.currentTime = 35;
    await flush();
    await expect(controls.play()).resolves.toBeUndefined();
    expect(player.calls).toContain("play");
  });
});

describe("事件翻译", () => {
  it("库的事件落到页面的回调；时间是秒；错误取消息", async () => {
    await startSoftPlayer(setup(), loadFake);
    const player = FakePlayer.last;
    player.emit("time", 30_000n);
    player.emit("playing");
    player.emit("played");
    player.emit("paused");
    player.emit("ended");
    player.emit("error", new Error("decode failed"));
    expect(events.time).toHaveBeenCalledWith(30);
    expect(events.play).toHaveBeenCalledTimes(2);
    expect(events.pause).toHaveBeenCalledTimes(1);
    expect(events.end).toHaveBeenCalledTimes(1);
    expect(events.error).toHaveBeenCalledWith("decode failed");
    player.emit("error", "boom");
    expect(events.error).toHaveBeenCalledWith("boom");
  });

  it("收尾：不再听库的事件、清掉画面流、让库释放解码线程", async () => {
    const controls = await startSoftPlayer(setup(), loadFake);
    const player = FakePlayer.last;
    const listeners = [...player.handlers.values()].reduce((sum, set) => sum + set.size, 0);
    expect(listeners).toBe(6);
    controls.destroy?.();
    expect([...player.handlers.values()].every((set) => set.size === 0)).toBe(true);
    expect(video.srcObject).toBeNull();
    expect(player.calls).toContain("destroy");
    player.emit("time", 1000n);
    expect(events.time).not.toHaveBeenCalled();
  });
});

describe("库的加载地址与缓存", () => {
  it("加载的是稳定入口，地址从站点根目录起算：播放页在多级路径下面，相对地址会落错地方", () => {
    expect(stagedSoftLibraryUrl("http://site.test/play/7705824595416190014/6")).toBe("http://site.test/software/avplayer/lib/entry.js");
    expect(stagedSoftLibraryUrl("https://drama.example/")).toBe("https://drama.example/software/avplayer/lib/entry.js");
  });

  it("入口里带着解码器指纹时，解码器走带指纹的地址（内容不变地址不变，浏览器可以一直缓存）", async () => {
    await startSoftPlayer(setup(), async () => ({ default: FakePlayer, wasmRevision: "0123456789abcdef" }));
    expect(FakePlayer.last.options.wasmBaseUrl).toBe("http://site.test/software/avplayer/v/0123456789abcdef");
  });

  it("指纹不是一串十六进制（入口损坏或被篡改）时，退回不带指纹的基址，不把怪东西拼进地址", async () => {
    await startSoftPlayer(setup(), async () => ({ default: FakePlayer, wasmRevision: "../x" }));
    expect(FakePlayer.last.options.wasmBaseUrl).toBe("http://site.test/software/avplayer");
  });
});

describe("切集竞态防护", () => {
  it("加载中途 signal.abort() 后不覆写共享 <video>.srcObject、不触发 events.ready", async () => {
    const controller = new AbortController();
    const otherStream = new MediaStream();
    video.srcObject = otherStream;

    let releaseLoad!: () => void;
    const gate = new Promise<void>((r) => (releaseLoad = r));
    const slowLoad: LoadSoftLibrary = async () => {
      await gate;
      return { default: FakePlayer };
    };

    const p = startSoftPlayer({ ...setup(), signal: controller.signal }, slowLoad);
    controller.abort();
    releaseLoad();

    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(video.srcObject).toBe(otherStream);
    expect(events.ready).not.toHaveBeenCalled();
  });

  it("destroy() 当 video.srcObject 已被替换为新流时不误清空", async () => {
    const controls = await startSoftPlayer(setup(), loadFake);
    const newerStream = new MediaStream();
    video.srcObject = newerStream;
    controls.destroy?.();
    expect(video.srcObject).toBe(newerStream);
  });
});

describe("软解音频自动播放兜底与恢复", () => {
  it("video.play() 被 NotAllowedError 拦截时自动静音重试并触发 autoplayMuted", async () => {
    const autoplayMuted = vi.fn();
    events.autoplayMuted = autoplayMuted;
    const playMock = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("blocked"), { name: "NotAllowedError" }))
      .mockResolvedValueOnce(undefined);
    HTMLMediaElement.prototype.play = playMock;

    const controls = await startSoftPlayer(setup(), loadFake);
    expect(playMock).toHaveBeenCalledTimes(2);
    expect(video.muted).toBe(true);
    expect(autoplayMuted).toHaveBeenCalledTimes(1);
    expect(controls.isAudioSuspended?.()).toBe(true);

    await controls.resumeAudio?.();
    expect(video.muted).toBe(false);
  });

  it("音频上下文被挂起时触发 autoplayMuted，并支持 resumeAudio 恢复", async () => {
    const autoplayMuted = vi.fn();
    events.autoplayMuted = autoplayMuted;
    class SuspendedPlayer extends FakePlayer {
      suspended = true;
      isSuspended() {
        return this.suspended;
      }
      async resume() {
        this.calls.push("resume");
      }
    }
    const controls = await startSoftPlayer(setup(), async () => ({ default: SuspendedPlayer }));
    await controls.play();
    expect(autoplayMuted).toHaveBeenCalledTimes(1);
    expect(controls.isAudioSuspended?.()).toBe(true);

    (FakePlayer.last as SuspendedPlayer).suspended = false;
    await controls.resumeAudio?.();
    expect(FakePlayer.last.calls).toContain("resume");
    expect(controls.isAudioSuspended?.()).toBe(false);
  });
});

describe("软解跨集交接", () => {
  it("load 一直不返回也能中止，立即释放且不会重复销毁", async () => {
    const controller = new AbortController();
    const gate = Promise.withResolvers<void>();
    class StuckPlayer extends FakePlayer {
      override gates = { load: gate.promise };
    }
    const starting = startSoftPlayer({ ...setup(), signal: controller.signal }, async () => ({ default: StuckPlayer }));
    await flush();
    const player = FakePlayer.last;
    controller.abort();
    const result = starting.catch((error: unknown) => error);
    await flush();
    expect(player.calls).toEqual(["load", "destroy"]);
    expect(video.srcObject).toBeNull();
    gate.resolve();
    expect(await result).toMatchObject({ name: "AbortError" });
    expect(events.ready).not.toHaveBeenCalled();
    expect(player.calls).toEqual(["load", "destroy"]);
  });

  it("同一 video 上一集销毁完成后才创建下一集播放器", async () => {
    const gate = Promise.withResolvers<void>();
    class SlowDestroyPlayer extends FakePlayer {
      override destroy() {
        return gate.promise;
      }
    }
    const old = await startSoftPlayer(setup(), async () => ({ default: SlowDestroyPlayer }));
    const player = FakePlayer.last;
    old.destroy?.();
    const next = startSoftPlayer(setup(), loadFake);
    await flush();
    expect(FakePlayer.last).toBe(player);
    gate.resolve();
    await next;
    expect(FakePlayer.last).not.toBe(player);
  });

  it("旧播放器销毁无响应时，最多等 3 秒，下一集仍可启动", async () => {
    vi.useFakeTimers();
    try {
      class StuckDestroyPlayer extends FakePlayer {
        override destroy() {
          return new Promise<void>(() => {});
        }
      }
      const old = await startSoftPlayer(setup(), async () => ({ default: StuckDestroyPlayer }));
      const player = FakePlayer.last;
      old.destroy?.();
      const next = startSoftPlayer(setup(), loadFake);
      await vi.advanceTimersByTimeAsync(3000);
      expect(FakePlayer.last).not.toBe(player);
      await next;
    } finally {
      vi.useRealTimers();
    }
  });
});
