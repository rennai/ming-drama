import { afterEach, describe, expect, it, vi } from "vitest";
import { preparePlayLink, requestPlayLink } from "@/lib/media/play-link-client";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("播放地址请求", () => {
  it("接口比导航更早失败时，播放页接收原错误，手动重试才重新取链", async () => {
    vi.stubGlobal("document", { createElement: () => ({ canPlayType: () => "" }) });
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("取链失败"))
      .mockResolvedValueOnce(Response.json({ url: "/retry.mp4" }));
    vi.stubGlobal("fetch", fetchMock);
    preparePlayLink("2", 61, "720P", "hema");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(requestPlayLink("2", 61, "720P", "hema", false)).rejects.toThrow("取链失败");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/series/2/link?source=hema");
    await expect(requestPlayLink("2", 61, "720P", "hema", false, true)).resolves.toMatchObject({
      url: "/retry.mp4",
    });
    expect(JSON.parse(fetchMock.mock.calls[1]?.[1].body)).toEqual({
      ep: 61,
      quality: "720P",
      nativeHevc: false,
      refresh: true,
    });
  });

  it("同集在途请求合并，旧响应不会覆盖重试结果，缓存按来源和清晰度隔离", async () => {
    const old = Promise.withResolvers<Response>();
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockImplementation(async () => Response.json({ url: "/new.mp4" }));
    vi.stubGlobal("fetch", fetchMock);
    const first = requestPlayLink("2", 62, "auto", undefined, true);
    expect(requestPlayLink("2", 62, "auto", "hongguo", true)).toBe(first);
    await requestPlayLink("2", 62, "auto", undefined, true, true);
    old.resolve(Response.json({ url: "/old.mp4" }));
    await first;
    await expect(requestPlayLink("2", 62, "auto", undefined, true)).resolves.toMatchObject({
      url: "/new.mp4",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await requestPlayLink("2", 62, "auto", "hema", true);
    await requestPlayLink("2", 62, "720P", undefined, true);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("请求超时后中止网络等待并释放在途记录", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        (_url, { signal }: RequestInit) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(signal.reason));
          }),
      )
      .mockResolvedValueOnce(Response.json({ url: "/ok.mp4" }));
    vi.stubGlobal("fetch", fetchMock);
    const result = expect(requestPlayLink("2", 63, "auto", undefined, false)).rejects.toThrow(
      "获取播放地址超时",
    );
    await vi.advanceTimersByTimeAsync(130_000);
    await result;
    await expect(requestPlayLink("2", 63, "auto", undefined, false)).resolves.toMatchObject({
      url: "/ok.mp4",
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});
