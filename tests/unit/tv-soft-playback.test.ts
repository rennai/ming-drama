// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startTvSoftPlayback } from "@/app/tv/soft-playback";
import { startSoftPlayer } from "@/lib/media/soft-player";

vi.mock("@/lib/media/soft-player", () => ({ startSoftPlayer: vi.fn() }));
const start = vi.mocked(startSoftPlayer);

function setup() {
  const video = document.createElement("video");
  video.play = vi.fn(async () => {});
  const options = {
    video,
    src: "/episode-2.mp4",
    file: new Blob(["episode 2"]),
    wantsPlay: vi.fn(() => true),
    loading: vi.fn(),
    release: vi.fn(),
    events: { error: vi.fn(), end: vi.fn() },
  };
  start.mockImplementation(async ({ events }) => {
    events.ready?.(video);
    return video;
  });
  return options;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  start.mockReset();
});

it("下载超时后取消旧请求，重取同一集，首帧到达后不再重试", async () => {
  const options = setup();
  const fetchMock = vi
    .fn()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValue({ ok: true, blob: async () => options.file });
  vi.stubGlobal("fetch", fetchMock);
  const cancel = startTvSoftPlayback({ ...options, file: null });
  expect(options.loading).toHaveBeenLastCalledWith("下载视频…");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetchMock.mock.calls[0]?.[1].signal.aborted).toBe(true);
  expect(fetchMock.mock.calls.map(([src]) => src)).toEqual([options.src, options.src]);
  expect(start).toHaveBeenCalledTimes(1);
  start.mock.calls[0]![0].events.firstFrame?.();
  await vi.advanceTimersByTimeAsync(90_000);
  expect(options.loading).toHaveBeenLastCalledWith("");
  expect(options.events.error).not.toHaveBeenCalled();
  cancel();
});

it("播放事件早于首帧，等待首帧超时只重建一次，仍失败则明确报错且不跳集", async () => {
  const options = setup();
  const cancel = startTvSoftPlayback(options);
  await vi.advanceTimersByTimeAsync(0);
  start.mock.calls[0]![0].events.play?.();
  expect(options.loading).toHaveBeenLastCalledWith("等待首帧…");
  await vi.advanceTimersByTimeAsync(15_000);
  expect(start.mock.calls[0]![0].signal?.aborted).toBe(true);
  expect(start.mock.calls[1]![0].file).toBe(options.file);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(start).toHaveBeenCalledTimes(2);
  expect(options.events.error).toHaveBeenCalledWith("等待首帧超时");
  expect(options.events.end).not.toHaveBeenCalled();
  cancel();
});

it("用户在首帧前暂停，停止等待且不擅自起播", async () => {
  const options = setup();
  const cancel = startTvSoftPlayback(options);
  await vi.advanceTimersByTimeAsync(0);
  options.wantsPlay.mockReturnValue(false);
  start.mock.calls[0]![0].events.pause?.();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(start).toHaveBeenCalledTimes(1);
  expect(options.video.play).toHaveBeenCalledTimes(1);
  expect(options.loading).toHaveBeenLastCalledWith("");
  expect(options.events.error).not.toHaveBeenCalled();
  cancel();
});

it("切集取消初始化，旧任务迟到的异常不会触发重试或污染新集", async () => {
  const options = setup();
  const gate = Promise.withResolvers<HTMLVideoElement>();
  start.mockReturnValueOnce(gate.promise);
  const cancel = startTvSoftPlayback(options);
  cancel();
  gate.reject(new Error("旧任务失败"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(start.mock.calls[0]![0].signal?.aborted).toBe(true);
  expect(start).toHaveBeenCalledTimes(1);
  expect(options.events.error).not.toHaveBeenCalled();
});
