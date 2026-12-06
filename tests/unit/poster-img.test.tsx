// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PosterImg, resetLoadedPosterUrlsForTest } from "@/components/poster-img";

/** 全站封面组件：懒加载属性与破图兜底（0001 计划 §2.6） */
describe("PosterImg", () => {
  afterEach(() => {
    cleanup();
    resetLoadedPosterUrlsForTest();
  });

  it("默认懒加载 + 异步解码 + 无 Referer", () => {
    render(<PosterImg src="/test-assets/posters/p01_shanhun.jpg" alt="闪婚厚爱" />);
    const img = screen.getByAltText("闪婚厚爱") as HTMLImageElement;
    expect(img.tagName).toBe("IMG");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("decoding")).toBe("async");
    expect(img.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(img.getAttribute("fetchpriority")).toBeNull();
    expect(img.getAttribute("src")).toBe("/test-assets/posters/p01_shanhun.jpg");
  });

  it("priority 时立即加载并高优先级取回", () => {
    render(<PosterImg src="/a.jpg" alt="首屏图" priority />);
    const img = screen.getByAltText("首屏图");
    expect(img.getAttribute("loading")).toBe("eager");
    expect(img.getAttribute("fetchpriority")).toBe("high");
  });

  it("className 透传到 img 元素", () => {
    render(<PosterImg src="/a.jpg" alt="带类名" className="custom-cls" />);
    expect(screen.getByAltText("带类名").classList.contains("custom-cls")).toBe(true);
  });

  it("加载失败时降级为内联透明占位（主题色由 img background 提供）", () => {
    render(<PosterImg src="/broken.jpg" alt="破图剧" />);
    const img = screen.getByAltText("破图剧") as HTMLImageElement;
    fireEvent.error(img);
    // 同一 <img> 元素换用内联占位地址，继承容器对 img 的全部尺寸规则
    expect(screen.getByAltText("破图剧")).toBeTruthy();
    const src = (screen.getByAltText("破图剧") as HTMLImageElement).src;
    expect(src.startsWith("data:image/svg+xml")).toBe(true);
    // 透明 SVG：不硬编码深色底，透出元素 background（--bg-poster-placeholder）
    expect(src.includes("%3Csvg")).toBe(true);
  });

  it("src 为空时直接渲染占位", () => {
    render(<PosterImg src="" alt="无封面" />);
    const img = screen.getByAltText("无封面") as HTMLImageElement;
    expect(img.src.startsWith("data:image/svg+xml")).toBe(true);
  });

  it("水合前已失败的图（complete 且 naturalWidth=0）由挂载 effect 兜底换占位", async () => {
    // 模拟浏览器在 React 挂载前已完成加载但失败（complete=true, naturalWidth=0），不会再派发 error 事件
    const spy = vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    try {
      render(<PosterImg src="/prefail.jpg" alt="预失败" />);
      await Promise.resolve();
      expect((screen.getByAltText("预失败") as HTMLImageElement).src.startsWith("data:image/svg+xml")).toBe(
        true,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("换图后重置失败态，新地址可重试", () => {
    const { rerender } = render(<PosterImg src="/a.jpg" alt="剧名" />);
    fireEvent.error(screen.getByAltText("剧名"));
    expect((screen.getByAltText("剧名") as HTMLImageElement).src.startsWith("data:image/svg+xml")).toBe(
      true,
    );
    rerender(<PosterImg src="/b.jpg" alt="剧名" />);
    expect((screen.getByAltText("剧名") as HTMLImageElement).getAttribute("src")).toBe("/b.jpg");
  });

  it("下载期间标记 data-loading，load 后移除且同图重渲染不会误加回", () => {
    const { rerender } = render(<PosterImg src="/cover.jpg" alt="加载中剧" />);
    const img = screen.getByAltText("加载中剧") as HTMLImageElement;
    expect(img.dataset.loading).toBe("1");

    fireEvent.load(img);
    expect(img.dataset.loading).toBeUndefined();

    // 同 src 父组件重渲染（如 alt/style 变更）不能把已加载完成的图重新标回 loading
    rerender(<PosterImg src="/cover.jpg" alt="加载中剧" className="extra" />);
    expect((screen.getByAltText("加载中剧") as HTMLImageElement).dataset.loading).toBeUndefined();
  });

  it("已加载成功过的封面卸载重挂载时不再挂 data-loading 且同步解码（防返回闪屏）", () => {
    const first = render(<PosterImg src="/cached-cover.jpg" alt="缓存剧" />);
    const img1 = screen.getByAltText("缓存剧") as HTMLImageElement;
    expect(img1.dataset.loading).toBe("1");
    expect(img1.getAttribute("loading")).toBe("lazy");
    expect(img1.getAttribute("decoding")).toBe("async");

    fireEvent.load(img1);
    expect(img1.dataset.loading).toBeUndefined();
    first.unmount();

    // 模拟详情页返回重新挂载：命中会话缓存，不挂 data-loading，立即 eager + sync 解码
    render(<PosterImg src="/cached-cover.jpg" alt="缓存剧" />);
    const img2 = screen.getByAltText("缓存剧") as HTMLImageElement;
    expect(img2.dataset.loading).toBeUndefined();
    expect(img2.getAttribute("loading")).toBe("eager");
    expect(img2.getAttribute("decoding")).toBe("sync");
  });
});
