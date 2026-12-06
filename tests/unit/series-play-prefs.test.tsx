// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getSeriesPlayPref,
  patchSeriesPlayPref,
  resetSeriesPlayPrefsForTest,
  seriesPrefKey,
} from "@/lib/series-play-prefs";
import {
  clearBrowseRestore,
  clearHomeRestore,
  markBrowseLeaveToDetail,
  markHomeLeaveToDetail,
  peekBrowseScroll,
  peekHomeScroll,
  resetBrowseScrollForTest,
  resetBrowseScrollKey,
  saveBrowseScroll,
  saveHomeScroll,
} from "@/lib/browse-scroll";
import { PlayProgress } from "@/app/play/[seriesId]/[ep]/_components/play-progress";
import { createPlayClock } from "@/app/play/[seriesId]/[ep]/_components/use-play-clock";

describe("剧集级播放偏好共享存储", () => {
  beforeEach(() => {
    resetSeriesPlayPrefsForTest();
  });

  it("seriesPrefKey 将空来源与默认源 hongguo 归一化为一致键值", () => {
    expect(seriesPrefKey("42")).toBe("hongguo:42");
    expect(seriesPrefKey("42", undefined)).toBe("hongguo:42");
    expect(seriesPrefKey("42", null)).toBe("hongguo:42");
    expect(seriesPrefKey("42", "hongguo")).toBe("hongguo:42");
    expect(seriesPrefKey("42", "xifan")).toBe("xifan:42");
  });

  it("按剧集写入与合并清晰度、倍速与横屏态，并持久化到 sessionStorage", () => {
    const k = seriesPrefKey("2");
    patchSeriesPlayPref(k, { quality: "720P" });
    patchSeriesPlayPref(k, { speed: "1.5×", landscape: true });

    expect(getSeriesPlayPref(k)).toEqual({
      quality: "720P",
      speed: "1.5×",
      landscape: true,
    });
    expect(getSeriesPlayPref(seriesPrefKey("3"))).toEqual({});

    // 验证 sessionStorage 落盘内容
    const raw = window.sessionStorage.getItem("mingdrama:seriesPlayPrefs");
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw!)).toEqual([[k, { quality: "720P", speed: "1.5×", landscape: true }]]);
  });
});

describe("找剧页滚动恢复状态机", () => {
  beforeEach(() => {
    resetBrowseScrollForTest();
  });

  it("仅在离开进详情或 popstate 后允许恢复，导航重置后不恢复", () => {
    saveBrowseScroll("channel=real-drama", { scrollTop: 420, genresExpanded: true });
    // 未标记进详情时不可恢复
    expect(peekBrowseScroll("channel=real-drama")).toBeNull();

    // 点击卡片进详情后允许恢复，且 StrictMode 多次只读 peek 均命中
    markBrowseLeaveToDetail();
    expect(peekBrowseScroll("channel=real-drama")).toEqual({ scrollTop: 420, genresExpanded: true });
    expect(peekBrowseScroll("channel=real-drama")).toEqual({ scrollTop: 420, genresExpanded: true });

    // 导航重置或消费后清除许可
    clearBrowseRestore();
    expect(peekBrowseScroll("channel=real-drama")).toBeNull();

    // 浏览器后退触发 popstate 后再次允许恢复
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(peekBrowseScroll("channel=real-drama")).toEqual({ scrollTop: 420, genresExpanded: true });
  });

  it("切换筛选清除对应 queryKey 的旧快照", () => {
    saveBrowseScroll("page=2", { scrollTop: 300, genresExpanded: false });
    markBrowseLeaveToDetail();
    resetBrowseScrollKey("page=2");
    expect(peekBrowseScroll("page=2")).toBeNull();
  });

  it("首页快照仅在进详情或 popstate 后允许恢复，导航重置后清空许可", () => {
    saveHomeScroll({ scrollTop: 520, board: "real-drama", activeIdx: 2 });
    expect(peekHomeScroll()).toBeNull();

    markHomeLeaveToDetail();
    expect(peekHomeScroll()).toEqual({ scrollTop: 520, board: "real-drama", activeIdx: 2 });

    clearHomeRestore();
    expect(peekHomeScroll()).toBeNull();

    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(peekHomeScroll()).toEqual({ scrollTop: 520, board: "real-drama", activeIdx: 2 });
  });
});

describe("PlayProgress 横竖屏进度条拖拽映射", () => {
  afterEach(() => {
    cleanup();
  });

  it("未旋转时按 clientX 映射到目标秒数，90° 横屏旋转后按 clientY 映射", () => {
    const clock = createPlayClock();
    clock.set({ duration: 200, position: 0 });
    const seekToSec = vi.fn();

    const { container } = render(
      <PlayProgress
        clock={clock}
        kind="narrow"
        started
        resumePos={0}
        resumeDur={200}
        seekToSec={seekToSec}
        isNarrow={() => true}
        flashHud={vi.fn()}
        wakeUi={vi.fn()}
      />,
    );
    const seekwrap = container.querySelector<HTMLElement>(".seekwrap")!;
    expect(seekwrap).toBeTruthy();

    // 竖屏未旋转：宽 360 × 高 20，clientX = 10 + 90 → 25% = 50s
    vi.spyOn(seekwrap, "getBoundingClientRect").mockReturnValue({
      left: 10,
      top: 700,
      width: 360,
      height: 20,
      right: 370,
      bottom: 720,
      x: 10,
      y: 700,
      toJSON: () => {},
    });
    fireEvent.pointerDown(seekwrap, { pointerId: 1, clientX: 100, clientY: 710 });
    fireEvent.pointerUp(seekwrap, { pointerId: 1, clientX: 100, clientY: 710 });
    expect(seekToSec).toHaveBeenLastCalledWith(50);

    // 横屏旋转 90° 后：宽 20 × 高 800，clientY = 20 + 400 → 50% = 100s
    vi.spyOn(seekwrap, "getBoundingClientRect").mockReturnValue({
      left: 10,
      top: 20,
      width: 20,
      height: 800,
      right: 30,
      bottom: 820,
      x: 10,
      y: 20,
      toJSON: () => {},
    });
    fireEvent.pointerDown(seekwrap, { pointerId: 2, clientX: 20, clientY: 420 });
    fireEvent.pointerUp(seekwrap, { pointerId: 2, clientX: 20, clientY: 420 });
    expect(seekToSec).toHaveBeenLastCalledWith(100);
  });
});
