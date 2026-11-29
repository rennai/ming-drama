"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { SiteShell } from "@/components/shell";
import { Card, ContRow } from "@/components/cards";
import { CardGridSkeleton, HeroSkeleton } from "@/components/skeletons";
import { Ic } from "@/components/icons";
import { PosterImg } from "@/components/poster-img";
import { api } from "@/lib/client";
import type { CatalogResult, SeriesSummary } from "@/lib/source/types";
import type { watchHistory } from "@/lib/db/schema";

type HistRow = typeof watchHistory.$inferSelect;

const HOME_BOARD: [string, string][] = [
  ["recommend", "真人"],
  ["new", "最新"],
  ["comic-drama", "漫剧"],
  ["ai-drama", "AI"],
];

/** 热播榜单内存缓存（TTL 60s）：切回已访问 Tab 不重复打接口，快切 Tab 也即时上屏 */
const BOARD_TTL_MS = 60_000;
const boardCache = new Map<string, { items: SeriesSummary[]; ts: number }>();

/** Tab → 目录接口 category 参 */
function boardCat(b: string): string {
  return b === "recommend" ? "recommend" : b === "new" ? "new-drama" : b;
}

function readBoardCache(cat: string): SeriesSummary[] | null {
  const hit = boardCache.get(cat);
  if (!hit || Date.now() - hit.ts > BOARD_TTL_MS) return null;
  return hit.items;
}

export default function HomePage() {
  const router = useRouter();
  const go = (p: string) => router.push(p);
  // Hero 焦点池独立于下方热播短剧 Tab，默认聚焦第 0 部（固定模式=长夜将明，与原型一致）
  const [activeIdx, setActiveIdx] = useState(0);

  const [hist, setHist] = useState<HistRow[]>([]);
  const [board, setBoard] = useState("recommend");
  // 惰性初始化：二次进入（重挂载）时直接从 60s 内存缓存恢复，避免 Hero 与热播网格永久空白
  const [heroPool, setHeroPool] = useState<SeriesSummary[]>(() => readBoardCache("recommend") ?? []);
  const [items, setItems] = useState<SeriesSummary[]>(() => readBoardCache(boardCat("recommend")) ?? []);
  // 首次加载未完成前显示骨架；缓存命中时惰性初始化已有数据，不闪骨架
  const [boardLoaded, setBoardLoaded] = useState(false);

  useEffect(() => {
    api.get<{ items: HistRow[] }>("/api/history").then((r) => setHist(r.items)).catch(() => {});
  }, []);

  // 切 Tab：优先命中短期内存缓存即时上屏（事件回调内 setState）；未命中时 effect 拉取
  const switchBoard = (k: string) => {
    if (k === board) return;
    setBoard(k);
    const cached = readBoardCache(boardCat(k));
    if (cached) {
      setItems(cached);
      if (k === "recommend") {
        setHeroPool((prev) => (prev.length > 0 ? prev : cached));
      }
    }
  };

  useEffect(() => {
    // 缓存命中时已在惰性初始化/切换回调里上屏，不再发请求
    // 缓存命中时惰性初始化已填充 items（空列表不写缓存，命中必有数据），无需再标 loaded
    if (readBoardCache(boardCat(board))) return;
    // stale 标记 + AbortController 双保险：快切 Tab 时旧请求真实取消、旧响应不覆盖新 Tab
    let stale = false;
    const ctrl = new AbortController();
    api.get<CatalogResult>(`/api/catalog?category=${encodeURIComponent(boardCat(board))}&page=1`, { signal: ctrl.signal })
      .then((r) => {
        if (stale) return;
        // 仅非空列表写入缓存，避免上游瞬态空响应被缓存 60s
        if (r.items.length > 0) {
          boardCache.set(boardCat(board), { items: r.items, ts: Date.now() });
        }
        setItems(r.items);
        if (board === "recommend") {
          setHeroPool((prev) => (prev.length > 0 ? prev : r.items));
        }
      })
      .catch(() => {})
      // 被中止的请求不关闭骨架：首屏快切 Tab 期间骨架保持到真正完成的那次请求
      .finally(() => {
        if (!stale) setBoardLoaded(true);
      });
    return () => {
      stale = true;
      ctrl.abort();
    };
  }, [board]);

  const isFixed = process.env.NEXT_PUBLIC_FIXED_DATA === "1";
  const fixedHero = ["3", "11", "2", "1", "5"]
    .map((id) => heroPool.find((d) => d.id === id))
    .filter((d): d is SeriesSummary => Boolean(d));
  // 真实模式下红果 ID 非 1..12，自动取推荐池前 5 部作为 Hero 焦点与缩略图列表（严格同源）
  const heroThumbs = isFixed && fixedHero.length > 0 ? fixedHero : heroPool.slice(0, 5);
  const safeIdx = heroThumbs.length > 0 ? activeIdx % heroThumbs.length : 0;
  const focus = heroThumbs[safeIdx] ?? null;
  const watching = hist.filter((h) => !h.done);

  return (
    <SiteShell>
      {focus ? (
        <HomeHero
          focus={focus}
        thumbs={heroThumbs}
        activeIdx={safeIdx}
        go={go}
        onSelect={setActiveIdx}
        onPrev={() =>
          setActiveIdx((i) => (i - 1 + Math.max(1, heroThumbs.length)) % Math.max(1, heroThumbs.length))
        }
          onNext={() => setActiveIdx((i) => (i + 1) % Math.max(1, heroThumbs.length))}
        />
      ) : (
        !boardLoaded && <HeroSkeleton />
      )}
      {watching.length > 0 && (
        <div className="sec">
          <div className="sechead">
            <h3>继续观看</h3>
            <button className="more" onClick={() => go("/history")}>
              查看全部 <Ic n="chevron-right" s={12} />
            </button>
          </div>
          <div className="hscroll">
            {watching.map((h) => (
              <ContRow
                key={h.id}
                h={{
                  seriesId: h.seriesId,
                  source: h.source,
                  cover: h.cover,
                  title: h.title,
                  lastEp: h.lastEp,
                  totalEps: h.totalEps,
                  positionSec: h.positionSec,
                  durationSec: h.durationSec,
                  redDots: h.redDots,
                  done: h.done,
                }}
              />
            ))}
          </div>
        </div>
      )}
      <div className="sec">
        <div className="sechead">
          <h3>热播短剧</h3>
          <div className="tabs">
            {HOME_BOARD.map(([k, n]) => (
              <button key={k} className={board === k ? "on" : ""} onClick={() => switchBoard(k)}>
                {n}
              </button>
            ))}
          </div>
          <button className="more" onClick={() => go("/browse")}>
            更多 <Ic n="chevron-right" s={12} />
          </button>
        </div>
        {items.length === 0 && !boardLoaded ? (
          <CardGridSkeleton count={12} />
        ) : (
          <div className="grid">
            {items.map((d, k) => (
              <Card key={d.id} d={d} solo={isFixed && d.id === "1" && k > 3} />
            ))}
          </div>
        )}
      </div>
    </SiteShell>
  );
}

function HomeHero({
  focus,
  thumbs,
  activeIdx,
  go,
  onSelect,
  onPrev,
  onNext,
}: {
  focus: SeriesSummary | null;
  thumbs: SeriesSummary[];
  activeIdx: number;
  go: (p: string) => void;
  onSelect: (idx: number) => void;
  onPrev: () => void;
  onNext: () => void;
}) {
  if (!focus) return null;
  return (
    <section className="hero" style={{ "--hero-img": `url('${focus.cover}')` } as React.CSSProperties}>
      {/* key 变化重建节点重放 260ms 淡入；底层透出页面底色防闪黑，400ms 内完全落定（视觉对照兼容） */}
      <div key={focus.id} className="bg md-hero-in" />
      <div key={`in-${focus.id}`} className="in md-hero-in">
        <span className="kick">
          {focus.heat ? `正在热播 · 站内热度破 ${focus.heat}` : "正在热播"}
        </span>
        <h2>{focus.title}</h2>
        <div className="meta">
          {focus.tags.length > 0 && <span>{focus.tags.join("·")}</span>}
          {focus.totalEps > 0 && <span>全 {focus.totalEps} 集</span>}
          {!focus.statusUnknown && (
            <span className="tag">{focus.status === "serial" ? "连载" : "完结"}</span>
          )}
        </div>
        <div className="btns">
          <button className="play" onClick={() => go(`/play/${focus.id}/1`)}>
            <Ic n="play" s={14} fill="currentColor" /> 立即播放
          </button>
          <button className="ghost" onClick={() => go(`/series/${focus.id}`)}>
            详情 · 选集
          </button>
        </div>
      </div>
      <div className="thumbs">
        {thumbs.length > 1 && (
          <button type="button" className="thnav" onClick={onPrev} aria-label="上一部" title="上一部">
            <Ic n="chevron-left" s={14} />
          </button>
        )}
        {thumbs.map((d, k) => {
          const active = k === activeIdx;
          const badge = !d.statusUnknown
            ? d.status === "serial"
              ? d.updatedEps > 0
                ? `更新至${d.updatedEps}`
                : "连载"
              : "完结"
            : d.totalEps > 0
              ? `全${d.totalEps}集`
              : "";
          return (
            <div
              key={d.id}
              role="button"
              tabIndex={0}
              aria-pressed={active}
              title={active ? `${d.title}（再次点击查看详情）` : `切换到《${d.title}》`}
              className={"th" + (active ? " on" : "")}
              onClick={() => (active ? go(`/series/${d.id}`) : onSelect(k))}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  if (active) go(`/series/${d.id}`);
                  else onSelect(k);
                }
              }}
            >
              <PosterImg src={d.cover} alt={d.title} priority />
              {badge && <i>{badge}</i>}
            </div>
          );
        })}
        {thumbs.length > 1 && (
          <button type="button" className="thnav" onClick={onNext} aria-label="下一部" title="下一部">
            <Ic n="chevron-right" s={14} />
          </button>
        )}
      </div>
    </section>
  );
}
