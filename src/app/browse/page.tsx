"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { hasVisitedNonPlayRoute, recordNonPlayPath, SiteShell } from "@/components/shell";
import { Card } from "@/components/cards";
import { Ic } from "@/components/icons";
import { useToast } from "@/components/providers";
import { api } from "@/lib/client";
import {
  clearBrowseRestore,
  markBrowseLeaveToDetail,
  peekBrowseScroll,
  resetBrowseScrollKey,
  saveBrowseScroll,
} from "@/lib/browse-scroll";
import {
  catalogCacheKey,
  fetchCatalogMeta,
  readCatalogList,
  readCatalogMeta,
  readGenreMap,
  writeCatalogList,
  writeGenres,
  type CatalogMeta,
} from "@/lib/catalog-cache";
import { pickDefaultChannel } from "@/lib/channel";
import { calcVisiblePages } from "@/lib/pagination";
import { buildBrowseQuery, parseBrowseParams, type BrowseParams } from "@/lib/url-params";
import { CardGridSkeleton } from "@/components/skeletons";
import type { CatalogResult, FilterOption, SeriesSummary } from "@/lib/source/types";

/**
 * 发现·分类（design.md §5.3）：
 *  - 顶部一级来源页签（可用来源由系统配置约束）；右侧「打开官网」外链
 *  - 有频道层的来源（如红果）：频道（真人/漫剧/AI/榜单）+ 对应题材（动态来自上游）或榜单
 *  - 扁平来源（如西饭/河马）：直接显示题材行；选项超过 20 项默认单行横滑，可一键展开/收起
 *  - 筛选/翻页状态与 URL 双向同步（?channel/?genre/?st/?sort/?page，默认值省略）：
 *    进详情再返回状态保留；站内再次带参数跳转本页时响应式生效
 *  - 缓存命中 0ms 瞬切（支持 SWR 后台刷新）；未命中直接切骨架屏，不再留半透明旧卡片
 */

/** 最近一次网络取回的列表；key 是它对应的请求标识 */
interface CatalogList {
  key: string;
  items: SeriesSummary[];
  hasMore: boolean;
  totalPages?: number;
  failed?: boolean;
}

/** URL 状态中要写入地址栏的字段 */
type SyncFields = Pick<BrowseParams, "source" | "channel" | "genre" | "st" | "sort" | "page">;

/** SSR 与首帧水合保持空查询串（零水合差异）；站内 SPA 切入/详情返回时首帧同步读地址栏 */
function readInitialBrowseKey(): string {
  if (typeof window === "undefined" || !hasVisitedNonPlayRoute()) return "";
  return new URLSearchParams(window.location.search).toString();
}

export default function BrowsePage() {
  // 不再用 <Suspense fallback={null}> + useSearchParams()：消除 Next.js 16 静态预取空洞在详情返回时造成的一帧空白闪烁
  return (
    <SiteShell>
      <BrowseInner />
    </SiteShell>
  );
}

function BrowseInner() {
  const toast = useToast();

  const [meta, setMeta] = useState<CatalogMeta | null>(() => readCatalogMeta());
  const [initKey] = useState(readInitialBrowseKey);
  const [init] = useState(() => parseBrowseParams(new URLSearchParams(initKey)));
  const [initRestore] = useState(() => peekBrowseScroll(initKey));
  const [source, setSource] = useState(init.source);
  const [channel, setChannel] = useState(init.channel);
  const [genre, setGenre] = useState(init.genre);
  const [flatCat, setFlatCat] = useState(init.flatCat);
  const [st, setSt] = useState(init.st);
  const [sort, setSort] = useState(init.sort);
  const [page, setPage] = useState(init.page);
  const [genresExpanded, setGenresExpanded] = useState(() => initRestore?.genresExpanded ?? false);
  const pendingScrollRef = useRef<number | null>(initRestore ? initRestore.scrollTop : null);
  /** 动态题材缓存（初始化自共享模块缓存，详情返回/切回频道零闪烁） */
  const [genreMap, setGenreMap] = useState<Record<string, FilterOption[]>>(() => readGenreMap());
  // 最近一次网络返回的列表；未匹配当前 listKey 时优先读共享内存缓存，仍未命中则展示骨架屏
  const [result, setResult] = useState<CatalogList | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    if (meta) return;
    let stale = false;
    // 取不到元信息时仍按默认来源出列表，只是没有筛选项
    fetchCatalogMeta()
      .then((m) => {
        if (!stale) setMeta(m);
      })
      .catch(() => {
        if (!stale) setMeta({ sources: [] });
      });
    return () => {
      stale = true;
    };
  }, [meta]);

  // URL → 页面状态：首帧水合后（直开 /browse?… 或 router.push 带参切入）、popstate 与导航复位时同步生效
  const spKeyRef = useRef(initKey);
  const applyExternalKey = useCallback((nextKey: string, forceReset = false) => {
    if (!forceReset && nextKey === spKeyRef.current) return;
    spKeyRef.current = nextKey;
    const parsed = parseBrowseParams(new URLSearchParams(nextKey));
    const snap = forceReset ? null : peekBrowseScroll(nextKey);
    pendingScrollRef.current = snap ? snap.scrollTop : null;
    setSource(parsed.source);
    setChannel(parsed.channel);
    setGenre(parsed.genre);
    setFlatCat(parsed.flatCat);
    setSt(parsed.st);
    setSort(parsed.sort);
    setPage(parsed.page);
    setGenresExpanded(snap?.genresExpanded ?? false);
  }, []);

  useLayoutEffect(() => {
    applyExternalKey(new URLSearchParams(window.location.search).toString());
  }, [applyExternalKey]);

  useEffect(() => {
    const onPop = () => applyExternalKey(new URLSearchParams(window.location.search).toString());
    const onReset = () => applyExternalKey("", true);
    window.addEventListener("popstate", onPop);
    window.addEventListener("mingdrama:browse-reset", onReset);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("mingdrama:browse-reset", onReset);
    };
  }, [applyExternalKey]);

  const cur = meta?.sources.find((s) => s.id === source) ?? meta?.sources[0];
  const activeSource = cur?.id ?? source;
  const channels = cur?.channels ?? [];
  const hasChannels = channels.length > 0;
  const activeChannel = hasChannels
    ? (channels.find((c) => c.id === channel) ?? pickDefaultChannel(channels))
    : null;

  /** 用户操作后把精简查询参数同步进地址栏（默认值省略，replaceState 不产生历史记录）；
   *  genre 默认取当前生效的题材：频道层用 genre，扁平来源用 flatCat（URL 统一表达为 ?genre=） */
  const syncUrl = useCallback(
    (patch: Partial<SyncFields>, opts?: { scrollTop?: boolean }) => {
      const merged: SyncFields = {
        source: activeSource,
        channel,
        genre: activeChannel ? genre : flatCat,
        st,
        sort,
        page,
        ...patch,
      };
      const query = buildBrowseQuery(merged);
      const nextKey = new URLSearchParams(query).toString();
      window.history.replaceState(null, "", `/browse${query}`);
      recordNonPlayPath(`/browse${query}`);
      // 同步 spKeyRef（用 URLSearchParams 与 searchParams.toString() 同口径），
      // 既跳过本次自触发，也确保随后点击导航「找剧」（/browse 无参）能识别为外部变更并复位筛选
      spKeyRef.current = nextKey;
      pendingScrollRef.current = null;
      clearBrowseRestore();
      resetBrowseScrollKey(nextKey);
      if (opts?.scrollTop !== false) {
        const body = document.querySelector<HTMLElement>(".body");
        if (body) body.scrollTop = 0;
      }
    },
    [activeSource, channel, genre, flatCat, activeChannel, st, sort, page],
  );

  const dynamicKey = activeChannel ? `${activeSource}:${activeChannel.id}` : "";
  const subLabel = activeChannel?.subLabel ?? "题材";
  const subOptions: FilterOption[] = useMemo(() => {
    if (activeChannel) {
      return activeChannel.subOptions ?? genreMap[dynamicKey] ?? [];
    }
    return (cur?.categories ?? []).map((c) => ({ id: c, label: c }));
  }, [activeChannel, genreMap, dynamicKey, cur]);

  const activeSub = useMemo(() => {
    if (activeChannel) {
      if (activeChannel.subOptions) {
        return activeChannel.subOptions.some((o) => o.id === genre)
          ? genre
          : (activeChannel.subOptions[0]?.id ?? "");
      }
      const cached = genreMap[dynamicKey];
      if (!cached || cached.length === 0) return genre;
      return cached.some((o) => o.id === genre) ? genre : (cached[0]?.id ?? "");
    }
    const cats = cur?.categories ?? [];
    return cats.includes(flatCat) ? flatCat : (cats[0] ?? "");
  }, [activeChannel, genre, genreMap, dynamicKey, cur, flatCat]);

  const sorts = cur?.sorts ?? [];
  const sortKey = sorts.includes(sort) ? sort : "hot";
  const reqCategory = activeChannel ? activeChannel.id : activeSub;
  const reqGenre = activeChannel ? activeSub : "";
  const listKey = catalogCacheKey({
    source: activeSource,
    category: reqCategory,
    genre: reqGenre,
    sort: sortKey,
    page,
  });

  // 同步命中共享内存缓存：切回已访问来源/题材或详情返回时 0ms 上屏，不经过骨架屏
  const activeData = useMemo<CatalogList | null>(() => {
    if (result?.key === listKey) return result;
    const hit = meta ? readCatalogList(listKey) : null;
    if (!hit) return null;
    return {
      key: listKey,
      items: hit.entry.items,
      hasMore: hit.entry.hasMore,
      totalPages: hit.entry.totalPages,
    };
  }, [meta, listKey, result]);

  useEffect(() => {
    // 等来源元信息就绪再取列表，避免先按不适用的选项多打一次请求
    if (!meta) return;
    const hit = readCatalogList(listKey);
    // 新鲜缓存直接复用，不再发请求；陈旧缓存（stale=true）则先展示旧数据，后台静默刷新
    if (hit && !hit.stale) return;
    const q = new URLSearchParams({ page: String(page), sort: sortKey, source: activeSource });
    if (reqCategory) q.set("category", reqCategory);
    if (reqGenre) q.set("genre", reqGenre);
    // 先发的请求通过 AbortController 真实中止，后返回的过期响应一并丢弃
    let stale = false;
    const ctrl = new AbortController();
    api
      .get<CatalogResult>(`/api/catalog?${q}`, { signal: ctrl.signal })
      .then((r) => {
        if (stale) return;
        writeCatalogList(listKey, r);
        if (r.genres?.length && dynamicKey) {
          writeGenres(dynamicKey, r.genres);
          setGenreMap((prev) => {
            const curList = prev[dynamicKey];
            if (
              curList &&
              curList.length === r.genres!.length &&
              curList.every((o, i) => o.id === r.genres![i]?.id && o.label === r.genres![i]?.label)
            ) {
              return prev;
            }
            return { ...prev, [dynamicKey]: r.genres! };
          });
        }
        // 后台 SWR 静默刷新失败或返回空时保留已有旧数据；内容未变时跳过无意义重渲染
        if (hit && (r.failed || r.items.length === 0)) return;
        if (
          hit &&
          hit.entry.hasMore === r.hasMore &&
          hit.entry.totalPages === r.totalPages &&
          hit.entry.items.length === r.items.length &&
          hit.entry.items.every((it, i) => it.id === r.items[i]?.id && it.source === r.items[i]?.source)
        ) {
          return;
        }
        setResult({
          key: listKey,
          items: r.items,
          hasMore: r.hasMore,
          totalPages: r.totalPages,
          failed: r.failed,
        });
      })
      .catch(() => {
        if (stale || ctrl.signal.aborted || hit) return;
        setResult({ key: listKey, items: [], hasMore: false, failed: true });
      });
    return () => {
      stale = true;
      ctrl.abort();
    };
  }, [meta, activeSource, reqCategory, reqGenre, sortKey, page, listKey, dynamicKey, retryNonce]);

  const hasMore = activeData?.hasMore ?? false;
  const totalPages = activeData?.totalPages;
  const loading = activeData === null;

  const list = useMemo(
    () =>
      (activeData?.items ?? []).filter(
        (d) =>
          st === "全部" ||
          (!d.statusUnknown && (st === "完结" ? d.status === "fin" : d.status === "serial")),
      ),
    [activeData, st],
  );

  // 返回恢复滚动位置：列表就绪首帧同步赋给 .body.scrollTop，零跳动闪烁
  useLayoutEffect(() => {
    if (loading || pendingScrollRef.current === null) return;
    const body = document.querySelector<HTMLElement>(".body");
    if (!body) return;
    const target = pendingScrollRef.current;
    pendingScrollRef.current = null;
    clearBrowseRestore();
    body.scrollTop = target;
  }, [loading, list.length]);

  // 实时记录 .body 滚动位置（禁止在卸载 cleanup 中读 scrollTop，脱离 DOM 后会归零）
  useEffect(() => {
    const body = document.querySelector<HTMLElement>(".body");
    if (!body) return;
    const record = () => {
      if (loading || pendingScrollRef.current !== null) return;
      saveBrowseScroll(spKeyRef.current, { scrollTop: body.scrollTop, genresExpanded });
    };
    body.addEventListener("scroll", record, { passive: true });
    return () => body.removeEventListener("scroll", record);
  }, [loading, genresExpanded]);

  useEffect(() => {
    if (loading || pendingScrollRef.current !== null) return;
    const body = document.querySelector<HTMLElement>(".body");
    if (!body) return;
    saveBrowseScroll(spKeyRef.current, { scrollTop: body.scrollTop, genresExpanded });
  }, [genresExpanded, loading]);

  const openSourceSite = () => {
    const site = cur?.site;
    if (site) window.open(site, "_blank", "noopener");
  };

  const selectSub = (id: string) => {
    if (activeChannel) {
      setGenre(id);
      syncUrl({ channel: activeChannel.id, genre: id, page: 1 });
    } else {
      setFlatCat(id);
      syncUrl({ genre: id, page: 1 });
    }
    setPage(1);
  };

  const goPage = (n: number) => {
    // 越界（<1）与同页直接忽略，不发非法请求
    if (n < 1 || n === page) return;
    if (n > page && (!hasMore || (totalPages !== undefined && n > totalPages))) {
      toast("已经是最后一页");
      return;
    }
    setPage(n);
    syncUrl({ page: n }, { scrollTop: false });
    // 翻页后把滚动容器带回顶部；系统减少动态效果时直接跳转不平滑
    const reduceMotion =
      typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.querySelector(".body")?.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
  };

  const subChips = subOptions.map((opt) => (
    <button
      key={opt.id || "__all__"}
      className={"chip" + (activeSub === opt.id ? " on" : "")}
      onClick={() => selectSub(opt.id)}
    >
      {opt.label}
    </button>
  ));

  const pages = calcVisiblePages({ page, hasMore, totalPages });

  return (
    <>
      {/* 顶部一级来源栏（左侧来源页签，右侧「打开官网」外链；不重复渲染页面标题，窄屏由 SiteShell .mhead 承载、宽屏由侧栏高亮） */}
      {((meta?.sources.length ?? 0) > 0 || cur?.site) && (
        <div className="srcbar">
          {(meta?.sources.length ?? 0) > 0 && (
            <div className="srctabs" role="tablist" aria-label="来源">
              {meta!.sources.map((s) => (
                <button
                  key={s.id}
                  role="tab"
                  aria-selected={activeSource === s.id}
                  className={activeSource === s.id ? "on" : ""}
                  onClick={() => {
                    if (s.id === activeSource) return;
                    setSource(s.id);
                    setChannel("");
                    setGenre("");
                    setFlatCat("");
                    setPage(1);
                    setGenresExpanded(false);
                    // 排序是来源能力声明的一部分：切来源重置为默认最热，避免 ?sort=new 滞留到不支持排序的来源
                    setSort("hot");
                    syncUrl({ source: s.id, channel: "", genre: "", sort: "hot", page: 1 });
                  }}
                >
                  {s.label}
                </button>
              ))}
            </div>
          )}
          {/* 「打开官网」= 新标签页打开当前来源官网（design.md §5.3） */}
          {cur?.site && (
            <button className="more" onClick={openSourceSite}>
              打开官网 <Ic n="external-link" s={12} />
            </button>
          )}
        </div>
      )}
      <div className="ftool">
        {hasChannels && activeChannel && (
          <div className="frow">
            <span className="fk">频道</span>
            {channels.map((ch) => (
              <button
                key={ch.id}
                className={"chip" + (activeChannel.id === ch.id ? " on" : "")}
                onClick={() => {
                  if (ch.id === activeChannel.id) return;
                  setChannel(ch.id);
                  setGenre("");
                  setPage(1);
                  setGenresExpanded(false);
                  syncUrl({ channel: ch.id, genre: "", page: 1 });
                }}
              >
                {ch.label}
              </button>
            ))}
          </div>
        )}
        {subOptions.length > 1 &&
          (subOptions.length > 20 && !genresExpanded ? (
            <div className="frow fexpand">
              <span className="fk">{subLabel}</span>
              <div className="ftrack">{subChips}</div>
              <button className="fmore" onClick={() => setGenresExpanded(true)}>
                展开 <Ic n="chevron-down" s={12} />
              </button>
            </div>
          ) : (
            <div className="frow">
              <span className="fk">{subLabel}</span>
              {subChips}
              {subOptions.length > 20 && (
                <button className="fmore" onClick={() => setGenresExpanded(false)}>
                  收起 <Ic n="chevron-up" s={12} />
                </button>
              )}
            </div>
          ))}
        <div className="frow">
          <span className="fk">状态</span>
          {["全部", "完结", "连载"].map((c) => (
            <button
              key={c}
              className={"chip" + (st === c ? " on" : "")}
              onClick={() => {
                const next = c as BrowseParams["st"];
                setSt(next);
                syncUrl({ st: next });
              }}
            >
              {c}
            </button>
          ))}
          {sorts.length > 1 && (
            <>
              <span style={{ flex: 1 }} />
              <span className="fk">排序</span>
              {(["hot", "new"] as const)
                .filter((c) => sorts.includes(c))
                .map((c) => (
                  <button
                    key={c}
                    className={"chip" + (sortKey === c ? " on" : "")}
                    onClick={() => {
                      setSort(c);
                      // 排序变更后回到第 1 页，避免「第 3 页 + 最新」这类混乱组合
                      setPage(1);
                      syncUrl({ sort: c, page: 1 });
                    }}
                  >
                    {c === "hot" ? "最热" : "最新"}
                  </button>
                ))}
            </>
          )}
        </div>
      </div>
      {/* 未命中缓存的加载态直接展示同构骨架屏（不再把旧列表变淡悬停误导） */}
      {loading ? (
        <CardGridSkeleton count={12} />
      ) : activeData.failed && activeData.items.length === 0 ? (
        <div className="emptyhint">
          <span>列表加载失败，可稍后重试</span>
          <button
            className="btn sm"
            style={{ marginLeft: 10 }}
            onClick={() => {
              setResult(null);
              setRetryNonce((n) => n + 1);
            }}
          >
            重试
          </button>
        </div>
      ) : activeData.items.length > 0 && list.length === 0 && st !== "全部" ? (
        <div className="emptyhint">当前页没有「{st}」剧集，可切换状态或翻页查看</div>
      ) : list.length === 0 ? (
        <div className="emptyhint">暂无剧集，可切换来源或筛选条件重试</div>
      ) : (
        <div className="grid" onClickCapture={markBrowseLeaveToDetail}>
          {list.map((d) => (
            <Card key={`${d.source}-${d.id}`} d={d} />
          ))}
        </div>
      )}
      {!loading && (
        <div className="pgbar">
          <button
            className="pg"
            aria-label="上一页"
            onClick={() => goPage(page - 1)}
            disabled={page <= 1}
            style={page <= 1 ? { opacity: 0.4 } : undefined}
          >
            <Ic n="chevron-left" s={13} />
          </button>
          {pages.map((n) => (
            <button key={n} className={"pg" + (page === n ? " on" : "")} onClick={() => goPage(n)}>
              {n}
            </button>
          ))}
          <button
            className="pg"
            aria-label="下一页"
            onClick={() => goPage(page + 1)}
            disabled={!hasMore}
            style={!hasMore ? { opacity: 0.4 } : undefined}
          >
            <Ic n="chevron-right" s={13} />
          </button>
        </div>
      )}
    </>
  );
}
