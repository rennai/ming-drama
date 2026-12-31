"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * 全站通用弹层（与播放页 .epanel 解耦）：
 *  - 窄屏（<761px）：底部抽屉，含 env(safe-area-inset-bottom) 安全区；
 *  - 宽屏（≥761px）：居中模态卡片，支持点击遮罩、关闭按钮与 Escape 键关闭；
 *  - 焦点管理（0003 计划 §2.5）：打开时记录触发元素并自动聚焦弹层内首个可聚焦控件，
 *    Tab/Shift+Tab 在弹层内部循环（焦点陷阱，跳过禁用态控件），关闭卸载时把焦点还原给触发元素。
 *    生命周期 effect 只挂载一次：onClose 经 ref 跟踪最新引用，弹层内输入/状态更新不会重置焦点。
 */

const FOCUSABLE =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function Modal({
  title,
  className,
  onClose,
  children,
}: {
  title: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const modalRef = useRef<HTMLDivElement | null>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  // 跟踪最新 onClose：调用方多传内联箭头函数，若作为 effect 依赖会让焦点管理反复重置
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    restoreRef.current = document.activeElement as HTMLElement | null;
    // 自动聚焦弹层内首个可聚焦控件；没有可聚焦控件时聚焦弹层自身（tabIndex=-1）
    const focusables = modalRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
    const first = focusables?.[0];
    if (first) first.focus();
    else modalRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      // 焦点陷阱：Tab/Shift+Tab 始终在弹层内部循环（FOCUSABLE 已排除禁用态控件）
      const list = modalRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (!list || list.length === 0) {
        e.preventDefault();
        modalRef.current?.focus();
        return;
      }
      const firstEl = list[0]!;
      const lastEl = list[list.length - 1]!;
      const active = document.activeElement;
      const inside = active instanceof Node && modalRef.current?.contains(active);
      if (e.shiftKey && (active === firstEl || !inside)) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && (!inside || active === lastEl)) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      // 关闭卸载时把焦点还回触发按钮
      restoreRef.current?.focus?.();
    };
  }, []);

  return (
    <div
      className="modalbk"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onCloseRef.current();
      }}
    >
      <div className={className ? `modal ${className}` : "modal"} ref={modalRef} tabIndex={-1}>
        <div className="modal-hd">
          <b>{title}</b>
          <button type="button" className="modal-close" onClick={() => onCloseRef.current()}>
            关闭
          </button>
        </div>
        <div className="modal-bd">{children}</div>
      </div>
    </div>
  );
}
