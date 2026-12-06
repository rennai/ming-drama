"use client";

import { useEffect, useLayoutEffect, useRef, type CSSProperties, type MouseEventHandler } from "react";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/**
 * 全站封面图（0001 计划 §2.6）：懒加载 + 异步解码 + 无 Referer + 破图兜底。
 *  - 图片已加载完成的静止态下 DOM 与裸 <img> 完全一致（不包额外布局层），保证视觉对照逐像素兼容；
 *  - 加载失败时 onError 直接把元素换成内联透明 SVG 占位（仍是 <img>，透出 img 元素自身的
 *    background: var(--bg-poster-placeholder)，亮/暗主题自适应，继承容器对 img 的尺寸规则，
 *    不撑破外层 aspect-ratio）；换图（key 变化）时元素重建，失败态自动重置。
 *  - 水合前已加载失败的图（complete && naturalWidth === 0）不会再触发 error 事件，
 *    由挂载后的 effect 兜底检查并替换。
 */

/** 透明占位（颜色由 img 的 CSS background 提供，随主题变化；SVG 内联避免一次网络请求） */
const PLACEHOLDER_SRC =
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="3" height="4"/>');

/** 会话内已成功加载过的封面 URL（LRU 上限 500）：详情返回重挂载时直接同步解码呈现，不闪流光占位 */
const MAX_LOADED_URLS = 500;
const loadedUrls = new Set<string>();

function markUrlLoaded(url: string): void {
  if (!url || url === PLACEHOLDER_SRC) return;
  if (loadedUrls.has(url)) {
    loadedUrls.delete(url);
  } else if (loadedUrls.size >= MAX_LOADED_URLS) {
    const oldest = loadedUrls.keys().next().value;
    if (oldest !== undefined) loadedUrls.delete(oldest);
  }
  loadedUrls.add(url);
}

/** 测试用：清空会话已加载封面记忆 */
export function resetLoadedPosterUrlsForTest(): void {
  loadedUrls.clear();
}

interface PosterImgProps {
  src: string;
  alt: string;
  /** 首屏关键图：立即加载并高优先级取回（Hero 缩略图、详情大图等） */
  priority?: boolean;
  className?: string;
  style?: CSSProperties;
  onClick?: MouseEventHandler<HTMLImageElement>;
}

export function PosterImg({ src, alt, priority = false, className, style, onClick }: PosterImgProps) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const effectiveSrc = !src ? PLACEHOLDER_SRC : src;
  const knownLoaded = Boolean(src && loadedUrls.has(src));

  // 在首帧绘制前根据真实加载态维护 data-loading（不走 React className/state，避免父组件重渲染覆盖）：
  //  - 仍在下载且本会话未加载过：挂 data-loading="1"，由外层 .cv 显示整卡流光占位，图就绪后平滑淡入；
  //  - 命中浏览器缓存（complete && naturalWidth > 0）或本会话已成功加载过：直接呈现无闪烁；
  //  - 水合前已失败（complete && naturalWidth === 0）：兜底换透明占位。
  useIsomorphicLayoutEffect(() => {
    const el = imgRef.current;
    if (!el) return;
    if (!src) {
      delete el.dataset.loading;
      return;
    }
    if (el.complete) {
      delete el.dataset.loading;
      if (el.naturalWidth === 0 && el.getAttribute("src") !== PLACEHOLDER_SRC) {
        loadedUrls.delete(src);
        el.setAttribute("src", PLACEHOLDER_SRC);
      } else if (el.naturalWidth > 0) {
        markUrlLoaded(src);
      }
    } else if (loadedUrls.has(src)) {
      delete el.dataset.loading;
    } else {
      el.dataset.loading = "1";
    }
  }, [src, effectiveSrc]);

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={imgRef}
      key={effectiveSrc}
      src={effectiveSrc}
      alt={alt}
      loading={priority || knownLoaded ? "eager" : "lazy"}
      decoding={knownLoaded ? "sync" : "async"}
      referrerPolicy="no-referrer"
      fetchPriority={priority ? "high" : undefined}
      className={className}
      style={style}
      onClick={onClick}
      onLoad={(e) => {
        markUrlLoaded(src);
        delete e.currentTarget.dataset.loading;
      }}
      onError={(e) => {
        // 破图兜底：直接换内联透明占位地址（不经 React state，重渲染不丢）；key 保证换图后重置
        const el = e.currentTarget;
        loadedUrls.delete(src);
        delete el.dataset.loading;
        if (el.getAttribute("src") !== PLACEHOLDER_SRC) el.setAttribute("src", PLACEHOLDER_SRC);
      }}
    />
  );
}
