// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveMedia } from "@/lib/media/save";
import { buildCenc, buildClearTwin, KEY, pseudo, type FixtureOptions } from "./cenc-fixture";

/** 触发浏览器保存一集（行为规格 §13.5）：带密钥的加密档先取流、在本机解密再存；明文直连保存 */

const CDN = "https://v95-reading-video.qznovelvod.com/a.mp4";
const KEY_HEX = Buffer.from(KEY).toString("hex");
const options: FixtureOptions = {
  tracks: [{ handler: "vide", format: "hvc1", samples: Array.from({ length: 6 }, (_value, index) => pseudo(`sample-${index}`, 200)), chunks: [3, 3] }],
};
const encryptedFile = buildCenc(options);

let clicks: Array<{ href: string; download: string }>;
let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  clicks = [];
  // 浏览器里点击 <a download> 会弹出保存框：这里只记下它指向哪里
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicks.push({ href: this.href, download: this.download });
  });
  createObjectURL = vi.fn(() => "blob:saved");
  revokeObjectURL = vi.fn();
  Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, writable: true, configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectURL, writable: true, configurable: true });
  fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(new Uint8Array(encryptedFile)));
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("保存一集", () => {
  it("明文档：直接用直链触发保存，不取流", async () => {
    const failed = await saveMedia({ url: CDN, fileName: "第1集.mp4" });
    expect(failed).toBeNull();
    expect(clicks).toEqual([{ href: CDN, download: "第1集.mp4" }]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("加密档：取流解密后用解密结果触发保存，文件名不变；报告进度", async () => {
    const seen: number[] = [];
    const failed = await saveMedia({ url: CDN, fileName: "第6集.mp4", key: `  ${KEY_HEX.toUpperCase()} ` }, (percent) => seen.push(percent));
    expect(failed).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(CDN, { referrerPolicy: "no-referrer", credentials: "omit", signal: expect.any(AbortSignal) });
    const blob = createObjectURL.mock.calls[0]![0] as Blob;
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(buildClearTwin(options));
    expect(clicks).toEqual([{ href: "blob:saved", download: "第6集.mp4" }]);
    expect(seen.at(-1)).toBe(100);
    // 保存开始一段时间后才释放，免得浏览器还没读到
    expect(revokeObjectURL).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:saved");
  });

  it("取流或解密失败：不触发保存，把原因带回去", async () => {
    fetchMock.mockResolvedValueOnce(new Response("nope", { status: 403 }));
    expect(await saveMedia({ url: CDN, fileName: "x.mp4", key: KEY_HEX })).toBe("取流失败（HTTP 403）");
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array(64)));
    expect(await saveMedia({ url: CDN, fileName: "x.mp4", key: KEY_HEX })).toBe("解密失败，文件可能已损坏");
    expect(clicks).toEqual([]);
  });

  it("密钥格式不对：不取流", async () => {
    expect(await saveMedia({ url: CDN, fileName: "x.mp4", key: "not-a-key" })).toBe("密钥格式不对，无法解密");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("支持自定义 revokeDelayMs 与 AbortSignal 中止", async () => {
    const controller = new AbortController();
    const failed = await saveMedia({ url: CDN, fileName: "第6集.mp4", key: KEY_HEX }, undefined, {
      signal: controller.signal,
      revokeDelayMs: 8_000,
    });
    expect(failed).toBeNull();
    await vi.advanceTimersByTimeAsync(7_999);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:saved");

    const aborted = new AbortController();
    aborted.abort();
    expect(
      await saveMedia({ url: CDN, fileName: "第7集.mp4", key: KEY_HEX }, undefined, { signal: aborted.signal }),
    ).toBe("已取消");
  });
});
