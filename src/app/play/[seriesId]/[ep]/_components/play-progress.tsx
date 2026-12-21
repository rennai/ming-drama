"use client";

import { memo, useRef, useState } from "react";
import { fmtClock, usePlayClock, type PlayClock } from "./use-play-clock";

/**
 * 播放页进度条与时间文本（0002 计划 §2.1）：
 *  - 唯一随 timeupdate 高频重渲染的组件：订阅时钟 store，播放期间其余页面树零重渲染；
 *  - kind = "narrow"：窄屏 .pvfoot 内的进度条 + .tm 时间行；
 *    kind = "wide"：宽屏 .svbar 内的进度条（含 .seek-tip 悬停时间预览）；
 *    kind = "mini"：控制条隐藏态的 2px .pvminibar 静默细进度线；
 *  - DOM 类名与原型/既有选择器（.seekwrap/.seek/.buf/.seek-tip/.pvminibar/.svtime/.tm）保持 100% 不变；
 *  - 静默细进度线（.pvminibar i）用 transform: scaleX；带圆点手柄的进度条（.seek i）用 width% 避免手柄与圆角畸变；
 *  - 拖拽手势在组件内部实现：duration 通过 clock.get() 同步读取，不依赖闭包过期值。
 */

interface PlayProgressProps {
  clock: PlayClock;
  /** 服务端断点的兜底显示（当前集 metadata 未就绪时展示） */
  resumePos: number;
  resumeDur: number;
  /** 是否已起播（未起播时显示断点位置） */
  started: boolean;
  kind: "narrow" | "wide" | "mini" | "time";
  seekToSec: (sec: number) => void;
  isNarrow: () => boolean;
  flashHud: (text: string, ms?: number) => void;
  wakeUi: () => void;
}

function PlayProgressImpl({
  clock,
  resumePos,
  resumeDur,
  started,
  kind,
  seekToSec,
  isNarrow,
  flashHud,
  wakeUi,
}: PlayProgressProps) {
  const { position, buffered, duration, scrubSec } = usePlayClock(clock);
  const [hoverSeek, setHoverSeek] = useState<{ pct: number; sec: number } | null>(null);
  const dragRef = useRef<{ active: boolean; pointerId: number }>({ active: false, pointerId: -1 });

  const dispDur = duration || resumeDur || 0;
  const dispPos = scrubSec ?? (started || position > 0 ? position : resumePos);
  const pct = dispDur > 0 ? Math.min(100, Math.max(0, (dispPos / dispDur) * 100)) : 0;
  const bufPct = dispDur > 0 ? Math.min(100, Math.max(0, (buffered / dispDur) * 100)) : 0;

  const ratioFromPointer = (el: HTMLElement, clientX: number, clientY: number) => {
    const rect = el.getBoundingClientRect();
    // 横屏 CSS 旋转 90° 时进度条视觉水平轴对应视口 Y 轴
    if (rect.height > rect.width) {
      return rect.height > 0 ? Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)) : 0;
    }
    return rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
  };
  const durNow = () => {
    const c = clock.get();
    return c.duration || resumeDur || 0;
  };

  const onSeekDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const dur = durNow();
    if (dur <= 0) return;
    const el = e.currentTarget;
    el.setPointerCapture?.(e.pointerId);
    dragRef.current = { active: true, pointerId: e.pointerId };
    clock.set({ scrubSec: ratioFromPointer(el, e.clientX, e.clientY) * dur });
    wakeUi();
  };

  const onSeekMove = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const dur = durNow();
    if (dur <= 0) return;
    const ratio = ratioFromPointer(e.currentTarget, e.clientX, e.clientY);
    const sec = ratio * dur;
    if (dragRef.current.active && dragRef.current.pointerId === e.pointerId) {
      clock.set({ scrubSec: sec });
      if (isNarrow()) flashHud(`${fmtClock(sec)} / ${fmtClock(dur)}`, 800);
    } else if (!isNarrow()) {
      setHoverSeek({ pct: ratio * 100, sec });
    }
  };

  const onSeekUp = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!dragRef.current.active || dragRef.current.pointerId !== e.pointerId) return;
    dragRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      /* capture 已被释放等场景忽略 */
    }
    const sec = ratioFromPointer(e.currentTarget, e.clientX, e.clientY) * durNow();
    clock.set({ scrubSec: null });
    seekToSec(sec);
    wakeUi();
  };

  /** 拖拽被系统打断（pointercancel）：只清理拖拽态与预览，不把打断位置误报成 seek */
  const onSeekCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!dragRef.current.active || dragRef.current.pointerId !== e.pointerId) return;
    dragRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      /* capture 已被释放等场景忽略 */
    }
    clock.set({ scrubSec: null });
    wakeUi();
  };

  if (kind === "mini") {
    return (
      <div className="pvminibar">
        <i style={{ transform: `scaleX(${pct / 100})` }} />
      </div>
    );
  }

  if (kind === "time") {
    return (
      <span className="svtime">
        {fmtClock(dispPos)} / {dispDur > 0 ? fmtClock(dispDur) : "--:--"}
      </span>
    );
  }

  // 进度填充用 width%（含圆点手柄 ::after 与圆角，scaleX 会把 12px 圆点压成细针）；
  // 该条被隔离在轻量 PlayProgress 内且绝对定位，不会引起舞台外围重排
  const seek = (
    <div className="seek">
      <span className="buf" style={{ width: `${bufPct}%` }} />
      <i style={{ width: `${pct}%` }} />
    </div>
  );

  if (kind === "wide") {
    return (
      <div
        className={"seekwrap" + (scrubSec !== null ? " drag" : "")}
        onPointerDown={onSeekDown}
        onPointerMove={onSeekMove}
        onPointerUp={onSeekUp}
        onPointerCancel={onSeekCancel}
        onPointerLeave={() => setHoverSeek(null)}
      >
        {hoverSeek && dispDur > 0 && (
          <span className="seek-tip" style={{ left: `${hoverSeek.pct}%` }}>
            {fmtClock(hoverSeek.sec)}
          </span>
        )}
        {seek}
      </div>
    );
  }

  return (
    <div
      className={"seekwrap" + (scrubSec !== null ? " drag" : "")}
      role="slider"
      aria-label="播放进度"
      aria-valuemin={0}
      aria-valuemax={Math.round(dispDur)}
      aria-valuenow={Math.round(dispPos)}
      aria-valuetext={`${fmtClock(dispPos)} / ${dispDur > 0 ? fmtClock(dispDur) : "--:--"}`}
      onPointerDown={onSeekDown}
      onPointerMove={onSeekMove}
      onPointerUp={onSeekUp}
      onPointerCancel={onSeekCancel}
    >
      {seek}
    </div>
  );
}

export const PlayProgress = memo(PlayProgressImpl);
