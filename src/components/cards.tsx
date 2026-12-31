"use client";

import Link from "next/link";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { Ic } from "@/components/icons";
import { PosterImg } from "@/components/poster-img";
import { useToast } from "@/components/providers";
import { withSource } from "@/lib/client";
import type { EpisodeDetail, SeriesSummary } from "@/lib/source/types";

/** 共享展示组件（与原型同构）：Badge/Card/ContRow/EpSelectBar/EpGrid */

/** 封面右下角状态与集数角标：完结「全 N 集」、连载「更新至 N 集」、状态未知「共 N 集」 */
export function Badge({ d }: { d: SeriesSummary }) {
  if (d.statusUnknown) {
    return d.totalEps > 0 ? <span className="epbdg">共 {d.totalEps} 集</span> : null;
  }
  if (d.status === "serial") {
    return (
      <span className="epbdg up">
        {d.updatedEps > 0 ? `更新至 ${d.updatedEps} 集` : "连载中"}
      </span>
    );
  }
  return (
    <span className="epbdg">
      {d.totalEps > 0 ? `全 ${d.totalEps} 集` : "完结"}
    </span>
  );
}

export const Card = memo(function Card({
  d,
  solo,
  sourceLabel,
}: {
  d: SeriesSummary;
  go?: (path: string) => void;
  solo?: boolean;
  sourceLabel?: string;
}) {
  // 原生 <Link prefetch={false}>（0003 §2.5）：真实链接语义 + 右键/中键新开；CSS 保持 .card 布局零像素变化
  return (
    <Link className="card" href={withSource(`/series/${d.id}`, d.source)} prefetch={false}>
      <div className="cv">
        <PosterImg src={d.cover} alt={d.title} />
        {sourceLabel && <span className="srcbdg">{sourceLabel}</span>}
        <Badge d={d} />
        {solo && <span className="bdg solo">独播</span>}
      </div>
      <b title={d.title}>{d.title}</b>
      <span className="hp">
        <Ic n="flame" s={12} /> {d.heat}
      </span>
      <span className="tgs">
        {d.tags.map((t) => (
          <i key={t}>{t}</i>
        ))}
      </span>
    </Link>
  );
});

export interface HistRowLike {
  seriesId: string;
  source?: string;
  cover: string;
  title: string;
  lastEp: number;
  totalEps: number;
  positionSec: number;
  durationSec: number;
  redDots: number;
  done: boolean;
}

export function ContRow({ h }: { h: HistRowLike }) {
  const pc = h.durationSec > 0 ? Math.min(h.positionSec / h.durationSec, 1) : 0;
  // 原生 <Link prefetch={false}>（0003 §2.5）
  return (
    <Link className="wcard" href={withSource(`/play/${h.seriesId}/${h.lastEp}`, h.source)} prefetch={false}>
      <div className="cv">
        <PosterImg src={h.cover} alt={h.title} priority />
        {h.redDots > 0 ? <span className="bdg up">+{h.redDots} 更新</span> : null}
        <div className="prog">
          <i style={{ width: `${pc * 100}%` }} />
        </div>
      </div>
      <b title={h.title}>{h.title}</b>
      <span>
        <span>看到第 {h.lastEp} 集</span>
        <span className="hp">
          <Ic n="play" s={11} fill="currentColor" /> 续播
        </span>
      </span>
    </Link>
  );
}

/** 选集工具条：选择开关（再点一次退出并清空所有选集）+ 集数说明 */
export function EpSelectBar({
  d,
  selecting,
  toggleSelecting,
}: {
  d: { totalEps: number; status: string; updatedEps: number };
  selecting: boolean;
  toggleSelecting: () => void;
}) {
  return (
    <div className="rangebar">
      <button className={"chip" + (selecting ? " on" : "")} onClick={toggleSelecting}>
        选择
      </button>
      <span className="cnt">
        共 {d.totalEps} 集
        {d.status === "serial" ? ` · 已更新 ${d.updatedEps} 集` : ""}
      </span>
    </div>
  );
}

export function EpGrid({
  d,
  cur,
  goPlay,
  selecting,
  sel,
  setSel,
}: {
  d: { episodes: EpisodeDetail[]; totalEps: number };
  cur: number;
  goPlay: (ep: number) => void;
  selecting: boolean;
  sel: Set<number>;
  setSel: (s: Set<number>) => void;
}) {
  const toast = useToast();
  // 按住滑动画一段：记下起点与画/擦方向，滑到哪就把 [起点,当前] 整段画上或擦掉
  const drag = useRef<{ anchor: number; erase: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!dragging) return;
    // 松手可能发生在网格外（鼠标拖出后释放）：挂窗级监听结束本次拖动
    const stop = () => {
      drag.current = null;
      setDragging(false);
    };
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, [dragging]);
  const paint = (from: number, to: number, erase: boolean) => {
    const [a, b] = from <= to ? [from, to] : [to, from];
    const next = new Set(sel);
    for (const e of d.episodes) {
      if (e.locked) continue; // 锁定集不可选
      if (e.ep < a || e.ep > b) continue;
      if (erase) next.delete(e.ep);
      else next.add(e.ep);
    }
    setSel(next);
  };
  const cells: ReactNode[] = [];
  for (const e of d.episodes) {
    const l = e.locked;
    cells.push(
      <button
        key={e.ep}
        data-ep={e.ep}
        className={
          "ep" +
          (l ? " lk" : e.ep === cur ? " cur" : e.ep < cur ? " wd" : "") +
          (sel.has(e.ep) ? " sel" : "")
        }
        onPointerDown={
          selecting && !l
            ? (ev) => {
                const erase = sel.has(e.ep);
                drag.current = { anchor: e.ep, erase };
                setDragging(true);
                paint(e.ep, e.ep, erase);
                ev.preventDefault(); // 拖动起手不触发文本选择等默认行为
              }
            : undefined
        }
        onClick={() =>
          l
            ? toast(`第 ${e.ep} 集不可播放：${e.lockedReason ?? "未更新"}`)
            : selecting
              ? undefined // 选择模式下单击在按下时已切换勾选，不进播放
              : goPlay(e.ep)
        }
      >
        {e.ep}
      </button>,
    );
  }
  return (
    <div
      className={"epgrid" + (selecting ? " selmode" : "")}
      onPointerMove={(ev) => {
        if (!drag.current) return;
        const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest("[data-ep]");
        if (el) paint(drag.current.anchor, Number((el as HTMLElement).dataset.ep), drag.current.erase);
      }}
    >
      {cells}
    </div>
  );
}
