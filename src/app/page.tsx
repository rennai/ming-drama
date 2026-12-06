"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { SiteShell } from "@/components/shell";
import { Card, ContRow } from "@/components/cards";
import { CardGridSkeleton, HeroSkeleton } from "@/components/skeletons";
import { Ic } from "@/components/icons";
import { PosterImg } from "@/components/poster-img";
import { api } from "@/lib/client";
import {
  clearHomeRestore,
  markHomeLeaveToDetail,
  peekHomeScroll,
  saveHomeScroll,
} from "@/lib/browse-scroll";
import {
  catalogCacheKey,
  fetchCatalogMeta,
  readCatalogList,
  readCatalogMeta,
  writeCatalogList,
  writeGenres,
} from "@/lib/catalog-cache";
import { resolveHomeTabs, type HomeTab } from "@/lib/channel";
import type { CatalogResult, SeriesSummary } from "@/lib/source/types";
import type { watchHistory } from "@/lib/db/schema";

type HistRow = typeof watchHistory.$inferSelect;

/** 会话级观看历史内存缓存：详情返回首页首帧即撑出「继续观看」区块高度，消除异步位移与滚动截断 */
let cachedHomeHist: HistRow[] | null = null;

function resolveCachedMeta(): { sourceId: string; tabs: HomeTab[]; defaultTab: string } | null {
  const meta = readCatalogMeta();
  if (!meta || meta.sources.length === 0) return null;
  const first = meta.sources[0]!;
  return { sourceId: first.id, ...resolveHomeTabs(first) };
}

export default function HomePage() {
  const router = useRouter();
  const go = (p: string) => router.push(p);
  // 惰性初始化：二次进入（重挂载）或与找剧页互切时直接从共享内存缓存恢复，避免 Hero 与热播网格闪烁
  const [initMeta] = useState(() => resolveCachedMeta());
  const [initRestore] = useState(() => peekHomeScroll());
  const initialBoard =
    initRestore?.board && (!initMeta || initMeta.tabs.some((t) => t.id === initRestore.board))
      ? initRestore.board
      : (initMeta?.defaultTab ?? "");
  // Hero 焦点池跟随默认频道前 5 部，切下方 Tab 不抖动
  const [activeIdx, setActiveIdx] = useState(() => initRestore?.activeIdx ?? 0);
  // 详情返回恢复首帧抑制 Hero 淡入闪烁；用户手动切换焦点时照常播放 260ms 过渡
  const [heroAnimReady, setHeroAnimReady] = useState(() => !initRestore);

  const [hist, setHist] = useState<HistRow[]>(() => cachedHomeHist ?? []);
  const [sourceId, setSourceId] = useState(() => initMeta?.sourceId ?? "hongguo");
  const [tabs, setTabs] = useState<HomeTab[]>(() => initMeta?.tabs ?? []);
  const [board, setBoard] = useState(() => initialBoard);
  const [heroPool, setHeroPool] = useState<SeriesSummary[]>(() => {
    if (!initMeta?.defaultTab) return [];
    const key = catalogCacheKey({ source: initMeta.sourceId, category: initMeta.defaultTab });
    return readCatalogList(key)?.entry.items ?? [];
  });
  const [items, setItems] = useState<SeriesSummary[]>(() => {
    if (!initMeta || !initialBoard) return [];
    const key = catalogCacheKey({ source: initMeta.sourceId, category: initialBoard });
    return readCatalogList(key)?.entry.items ?? [];
  });
  // 首次加载未完成前显示骨架；缓存命中时惰性初始化已有数据，不闪骨架
  const [boardLoaded, setBoardLoaded] = useState(false);
  const pendingScrollRef = useRef<number | null>(initRestore ? initRestore.scrollTop : null);

  useEffect(() => {
    api
      .get<{ items: HistRow[] }>("/api/history")
      .then((r) => {
        cachedHomeHist = r.items;
        setHist(r.items);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (readCatalogMeta()) return;
    let stale = false;
    fetchCatalogMeta()
      .then((r) => {
        if (stale) return;
        const first = r.sources[0] ?? null;
        const resolved = resolveHomeTabs(first);
        const sid = first?.id ?? "hongguo";
        setSourceId(sid);
        setTabs(resolved.tabs);
        setBoard((prev) => prev || resolved.defaultTab);
        const cached = readCatalogList(catalogCacheKey({ source: sid, category: resolved.defaultTab }));
        if (cached) {
          setItems((prev) => (prev.length > 0 ? prev : cached.entry.items));
          setHeroPool((prev) => (prev.length > 0 ? prev : cached.entry.items));
        }
      })
      .catch(() => {
        if (stale) return;
        const fallback = resolveHomeTabs(null);
        setTabs(fallback.tabs);
        setBoard((prev) => prev || fallback.defaultTab);
      });
    return () => {
      stale = true;
    };
  }, []);

  // 切 Tab：优先命中共享内存缓存即时上屏（事件回调内 setState）；未命中时 effect 拉取
  const switchBoard = (k: string) => {
    if (k === board) return;
    setBoard(k);
    const cached = readCatalogList(catalogCacheKey({ source: sourceId, category: k }));
    if (cached) {
      setItems(cached.entry.items);
      setHeroPool((prev) => (prev.length > 0 ? prev : cached.entry.items));
    }
  };

  useEffect(() => {
    if (!board) return;
    const key = catalogCacheKey({ source: sourceId, category: board });
    const cached = readCatalogList(key);
    // 新鲜命中时已在惰性初始化/切换回调里上屏，不再发请求；陈旧命中（stale=true）则后台静默刷新
    if (cached && !cached.stale) return;
    // stale 标记 + AbortController 双保险：快切 Tab 时旧请求真实取消、旧响应不覆盖新 Tab
    let stale = false;
    const ctrl = new AbortController();
    api
      .get<CatalogResult>(`/api/catalog?category=${encodeURIComponent(board)}&page=1`, { signal: ctrl.signal })
      .then((r) => {
        if (stale) return;
        writeCatalogList(key, r);
        if (r.genres?.length) writeGenres(`${sourceId}:${board}`, r.genres);
        if (!cached || r.items.length > 0) {
          setItems(r.items);
        }
        // 首次成功加载后锁定 Hero 焦点池（默认频道前 5 部），后续切 Tab 不污染 Hero
        setHeroPool((prev) => (prev.length > 0 ? prev : r.items));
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
  }, [board, sourceId]);

  // 返回首页首帧同步恢复 .body.scrollTop，零闪烁跳动
  useLayoutEffect(() => {
    if ((items.length === 0 && !boardLoaded) || pendingScrollRef.current === null) return;
    const body = document.querySelector<HTMLElement>(".body");
    if (!body) return;
    const target = pendingScrollRef.current;
    pendingScrollRef.current = null;
    clearHomeRestore();
    body.scrollTop = target;
  }, [items.length, boardLoaded]);

  // 实时记录首页 .body 滚动位置与当前 Tab / Hero 焦点
  useEffect(() => {
    const body = document.querySelector<HTMLElement>(".body");
    if (!body) return;
    const record = () => {
      if (pendingScrollRef.current !== null) return;
      saveHomeScroll({ scrollTop: body.scrollTop, board, activeIdx });
    };
    body.addEventListener("scroll", record, { passive: true });
    return () => body.removeEventListener("scroll", record);
  }, [board, activeIdx]);

  useEffect(() => {
    if (pendingScrollRef.current !== null) return;
    const body = document.querySelector<HTMLElement>(".body");
    if (!body) return;
    saveHomeScroll({ scrollTop: body.scrollTop, board, activeIdx });
  }, [board, activeIdx]);

  const isFixed = process.env.NEXT_PUBLIC_FIXED_DATA === "1";
  const heroThumbs = heroPool.slice(0, 5);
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
          animate={heroAnimReady}
          go={(p) => {
            markHomeLeaveToDetail();
            go(p);
          }}
          onSelect={(idx) => {
            setHeroAnimReady(true);
            setActiveIdx(idx);
          }}
          onPrev={() => {
            setHeroAnimReady(true);
            setActiveIdx((i) => (i - 1 + Math.max(1, heroThumbs.length)) % Math.max(1, heroThumbs.length));
          }}
          onNext={() => {
            setHeroAnimReady(true);
            setActiveIdx((i) => (i + 1) % Math.max(1, heroThumbs.length));
          }}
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
          <div className="hscroll" onClickCapture={markHomeLeaveToDetail}>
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
            {tabs.map((t) => (
              <button key={t.id} className={board === t.id ? "on" : ""} onClick={() => switchBoard(t.id)}>
                {t.label}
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
          <div className="grid" onClickCapture={markHomeLeaveToDetail}>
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
  animate,
  go,
  onSelect,
  onPrev,
  onNext,
}: {
  focus: SeriesSummary | null;
  thumbs: SeriesSummary[];
  activeIdx: number;
  animate: boolean;
  go: (p: string) => void;
  onSelect: (idx: number) => void;
  onPrev: () => void;
  onNext: () => void;
}) {
  if (!focus) return null;
  const animCls = animate ? " md-hero-in" : "";
  return (
    <section className="hero" style={{ "--hero-img": `url('${focus.cover}')` } as React.CSSProperties}>
      {/* key 变化重建节点重放 260ms 淡入；底层透出页面底色防闪黑，400ms 内完全落定（视觉对照兼容） */}
      <div key={focus.id} className={"bg" + animCls} />
      <div key={`in-${focus.id}`} className={"in" + animCls}>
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
