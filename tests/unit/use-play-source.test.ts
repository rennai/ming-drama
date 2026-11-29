// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePlaySource, type PlaySourceLink } from "@/lib/media/use-play-source";
import { discardPredecrypted, peekPredecrypted, startPredecrypt, storePredecrypted } from "@/lib/media/predecrypt";
import { buildCenc, buildClearTwin, KEY, pseudo, type FixtureOptions } from "./cenc-fixture";

/**
 * 把取链结果变成 <video> 可用地址的钩子（行为规格 §13.5）：
 * 明文立即给直链；加密档开始播放后取流、在本机解密，完成后给解密结果的 Blob 地址。
 */

const CDN = "https://v95-reading-video.qznovelvod.com/a.mp4";
const KEY_HEX = Buffer.from(KEY).toString("hex");
const PLAIN: PlaySourceLink = { url: CDN, encrypted: false };
const ENCRYPTED: PlaySourceLink = { url: CDN, encrypted: true, key: KEY_HEX };
const OTHER: PlaySourceLink = { ...ENCRYPTED, url: `${CDN}?720P` };
const THIRD: PlaySourceLink = { ...ENCRYPTED, url: `${CDN}?480P` };

/** 一个视频轨、6 个样本的加密文件 */
const options: FixtureOptions = {
  tracks: [{ handler: "vide", format: "hvc1", samples: Array.from({ length: 6 }, (_value, index) => pseudo(`sample-${index}`, 200)), chunks: [3, 3] }],
};
const encryptedFile = buildCenc(options);
const clearFile = buildClearTwin(options);

let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  createObjectURL = vi.fn(() => "blob:video");
  revokeObjectURL = vi.fn();
  Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, writable: true, configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectURL, writable: true, configurable: true });
  fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(new Uint8Array(encryptedFile)));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("播放地址", () => {
  it("明文档：立即给出直链，不取流", () => {
    const { result } = renderHook(() => usePlaySource(PLAIN, false));
    expect(result.current).toMatchObject({ src: CDN, progress: null, error: "" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("加密档：点播放之前什么都不做；点了才取流解密，完成后交给播放器的是解密后的内容", async () => {
    const { result, rerender } = renderHook(({ started }) => usePlaySource(ENCRYPTED, started), {
      initialProps: { started: false },
    });
    expect(result.current.src).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();

    rerender({ started: true });
    await waitFor(() => expect(result.current.src).toBe("blob:video"));
    // 取流不带 Referer 与 Cookie
    expect(fetchMock).toHaveBeenCalledWith(CDN, { referrerPolicy: "no-referrer", credentials: "omit", signal: expect.any(AbortSignal) });
    const blob = createObjectURL.mock.calls[0]![0] as Blob;
    expect(blob.type).toBe("video/mp4");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(clearFile);
    expect(result.current.progress).toBeNull();
    expect(result.current.error).toBe("");
  });

  it("解密期间报告进度、还不给地址", async () => {
    let release!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (release = resolve)));
    const { result } = renderHook(() => usePlaySource(ENCRYPTED, true));
    await waitFor(() => expect(result.current.progress).toBe(0));
    expect(result.current.src).toBe("");
    await act(async () => release(new Response(new Uint8Array(encryptedFile))));
    await waitFor(() => expect(result.current.src).toBe("blob:video"));
    expect(result.current.progress).toBeNull();
  });

  it("解密失败：给出原因、不给地址；重试会再来一次", async () => {
    fetchMock.mockResolvedValueOnce(new Response("nope", { status: 403 }));
    const { result } = renderHook(() => usePlaySource(ENCRYPTED, true));
    await waitFor(() => expect(result.current.error).toBe("取流失败（HTTP 403）"));
    expect(result.current.src).toBe("");
    expect(result.current.progress).toBeNull();

    act(() => result.current.retry());
    await waitFor(() => expect(result.current.src).toBe("blob:video"));
    expect(result.current.error).toBe("");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("取链没带回能用的密钥：如实报错，不取流", () => {
    const { result } = renderHook(() => usePlaySource({ ...ENCRYPTED, key: "abc" }, true));
    expect(result.current.error).toContain("密钥");
    expect(result.current.progress).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("换了地址：上一份解密结果立即释放，进行中的解密被中止", async () => {
    const signals: AbortSignal[] = [];
    fetchMock.mockImplementation((_url: string, init: RequestInit) => {
      signals.push(init.signal as AbortSignal);
      return new Promise<Response>(() => {});
    });
    const { result, rerender } = renderHook(({ link }) => usePlaySource(link, true), { initialProps: { link: ENCRYPTED } });
    await waitFor(() => expect(signals).toHaveLength(1));

    rerender({ link: OTHER });
    await waitFor(() => expect(signals).toHaveLength(2));
    expect(signals[0]!.aborted).toBe(true); // 上一条地址的解密不再继续
    expect(result.current.src).toBe("");
  });

  it("解密完成后换到别的地址：新的一份解好之前不给地址；替换时释放旧的，离开页面时释放当前的", async () => {
    const { result, rerender, unmount } = renderHook(({ link }) => usePlaySource(link, true), { initialProps: { link: ENCRYPTED } });
    await waitFor(() => expect(result.current.src).toBe("blob:video"));
    expect(revokeObjectURL).not.toHaveBeenCalled();

    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    rerender({ link: OTHER });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(result.current.src).toBe("");
    expect(revokeObjectURL).not.toHaveBeenCalled(); // 新的一份还没解好，上一份先留着

    // 第三条地址解出一份新的：旧的被替换、释放，进行中的那次被中止
    fetchMock.mockImplementation(async () => new Response(new Uint8Array(encryptedFile)));
    createObjectURL.mockReturnValue("blob:second");
    rerender({ link: THIRD });
    await waitFor(() => expect(result.current.src).toBe("blob:second"));
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:video");
    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:second");
    // 每一次取流在不再需要时都被中止（含离开页面时刚完成的那次）
    expect(fetchMock.mock.calls.map(([, init]) => (init as RequestInit).signal?.aborted)).toEqual([true, true, true]);
  });

  it("换回已经解密过的地址：直接复用，不重新取流", async () => {
    const { result, rerender } = renderHook(({ link }) => usePlaySource(link, true), { initialProps: { link: ENCRYPTED } });
    await waitFor(() => expect(result.current.src).toBe("blob:video"));
    rerender({ link: PLAIN });
    expect(result.current.src).toBe(PLAIN.url);
    rerender({ link: ENCRYPTED });
    expect(result.current.src).toBe("blob:video");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });
});

describe("下一集预解密缓存（0003 计划 §2.3）", () => {
  it("命中预解密缓存时直接返回 src/file，不重新取流；槽位所有权移交", async () => {
    storePredecrypted({ forUrl: CDN, blobUrl: "blob:predecrypted", file: new Blob([new Uint8Array(clearFile)]) });
    const { result, unmount } = renderHook(() => usePlaySource(ENCRYPTED, true));
    await waitFor(() => expect(result.current.src).toBe("blob:predecrypted"));
    expect(result.current.file).toBeTruthy();
    expect(result.current.progress).toBeNull();
    // 未走网络取流解密
    expect(fetchMock).not.toHaveBeenCalled();
    unmount();
    // 所有权已移交：卸载释放的是移交后的 blob:predecrypted，槽位已清空
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:predecrypted");
  });

  it("缓存不匹配当前地址时不命中，仍走正常取流", async () => {
    storePredecrypted({ forUrl: `${CDN}?480P`, blobUrl: "blob:other", file: new Blob([new Uint8Array(clearFile)]) });
    const { result, unmount } = renderHook(() => usePlaySource(ENCRYPTED, true));
    await waitFor(() => expect(result.current.src).toBe("blob:video"));
    expect(fetchMock).toHaveBeenCalled();
    unmount();
  });
});

describe("预解密缓存消费生命周期（0003 审查 P1-5）", () => {
  beforeEach(() => {
    // 清理上一用例遗留的槽位（revoke 残留记录随即重置，保证本用例从零开始）
    discardPredecrypted();
    revokeObjectURL.mockClear();
    fetchMock.mockClear();
  });

  it("挂载后立即卸载（cleanup 取消 0ms 定时器）：槽未被消费、无泄漏，二次挂载仍命中", async () => {
    storePredecrypted({ forUrl: CDN, blobUrl: "blob:pre-strict", file: new Blob([new Uint8Array(clearFile)]) });
    const first = renderHook(() => usePlaySource(ENCRYPTED, true));
    // cleanup 在 0ms 定时器触发前执行：所有权未移交
    first.unmount();
    expect(peekPredecrypted(CDN)).toBe(true);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    // StrictMode 第二次挂载：缓存仍可命中，不重新取流
    const second = renderHook(() => usePlaySource(ENCRYPTED, true));
    await waitFor(() => expect(second.result.current.src).toBe("blob:pre-strict"));
    expect(fetchMock).not.toHaveBeenCalled();
    second.unmount();
    // 所有权移交后由 hook 的卸载逻辑释放
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:pre-strict");
  });

  it("后台预解密正在进行中（inflight 未落槽）时切到该集：直接接管在途 Promise，零重复请求", async () => {
    let resolveInflight!: (file: Blob) => void;
    const bgFetcher = vi.fn(
      () =>
        new Promise<Blob>((resolve) => {
          resolveInflight = resolve;
        }),
    );
    expect(startPredecrypt(CDN, KEY, bgFetcher)).toBe(true);
    expect(bgFetcher).toHaveBeenCalledTimes(1);

    const { result, unmount } = renderHook(() => usePlaySource(ENCRYPTED, true));
    // 等待 0ms 定时回调接管在途预解密任务
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    // 不应触发前景重复 fetch
    expect(fetchMock).not.toHaveBeenCalled();

    // 后台在途任务完成：直接交付给 usePlaySource，且不写回预解密槽位
    await act(async () => {
      resolveInflight(new Blob([new Uint8Array(clearFile)], { type: "video/mp4" }));
    });
    await waitFor(() => expect(result.current.src).toBe("blob:video"));
    expect(peekPredecrypted(CDN)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:video");
  });
});
