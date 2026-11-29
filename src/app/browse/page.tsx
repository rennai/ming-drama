"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { recordNonPlayPath, SiteShell } from "@/components/shell";
import { Card } from "@/components/cards";
import { Ic } from "@/components/icons";
import { useToast } from "@/components/providers";
import { api } from "@/lib/client";
import { pickDefaultChannel } from "@/lib/channel";
import { buildBrowseQuery, parseBrowseParams, type BrowseParams } from "@/lib/url-params";
import { CardGridSkeleton } from "@/components/skeletons";
import type { SourceEntry } from "@/lib/source";
import type { CatalogResult, FilterOption, SeriesSummary } from "@/lib/source/types";

/**
 * 发现·分类（design.md §5.3）：
 *  - 顶部一级来源页签（可用来源由系统配置约束）；右侧「打开官网」外链
 *  - 有频道层的来源（如红果）：频道（真人/漫剧/AI/榜单）+ 对应题材（动态来自上游）或榜单
 *  - 扁平来源（如西饭/河马）：直接显示题材行；选项超过 20 项默认单行横滑，可一键展开/收起
 *  - 筛选/翻页状态与 URL 双向同步（?channel/?genre/?st/?sort/?page，默认值省略）：
 *    进详情再返回状态保留；站内再次带参数跳转本页时响应式生效
 */

interface Meta {
  sources: SourceEntry[];
}

/** 最近一次取回的列表；key 是它对应的请求标识 */
interface CatalogList {
  key: string;
  items: SeriesSummary[];
  hasMore: boolean;
}

/** URL 状态中要写入地址栏的字段 */
type SyncFields = Pick<BrowseParams, "source" | "channel" | "genre" | "st" | "sort" | "page">;

export default function BrowsePage() {
  // SiteShell 放在 Suspense 外：静态壳（侧栏/页头）可参与预取 HTML；
  // useSearchParams 的筛选内容在边界内客户端渲染（Next 16 要求）
  return (
    <SiteShell>
      <Suspense fallback={null}>
        <BrowseInner />
      </Suspense>
    </SiteShell>
  );
}

function BrowseInner() {
  const toast = useToast();
  const searchParams = useSearchParams();

  const [meta, setMeta] = useState<Meta | null>(null);
  const [init] = useState(() => parseBrowseParams(searchParams));
  const [source, setSource] = useState(init.source);
  const [channel, setChannel] = useState(init.channel);
  const [genre, setGenre] = useState(init.genre);
  const [flatCat, setFlatCat] = useState(init.flatCat);
  const [st, setSt] = useState(init.st);
  const [sort, setSort] = useState(init.sort);
  const [page, setPage] = useState(init.page);
  const [genresExpanded, setGenresExpanded] = useState(false);
  /** 动态题材缓存（按 source:channel 存，切回已访问频道无需闪烁） */
  const [genreMap, setGenreMap] = useState<Record<string, FilterOption[]>>({});
  // 标识对不上当前请求=正在取（旧列表先变淡显示）
  const [result, setResult] = useState<CatalogList | null>(null);

  useEffect(() => {
    // 取不到元信息时仍按默认来源出列表，只是没有筛选项
    api.get<Meta>("/api/catalog/meta").then(setMeta).catch(() => setMeta({ sources: [] }));
  }, []);

  // URL → 页面状态：挂载后与站内带参跳转（router.push 到 /browse?…）时响应式生效。
  // 用户本页操作写入的同值参数再解析回来与 state 相同，setState 同值由 React 跳过，无额外渲染。
  const spKey = searchParams.toString();
  const spKeyRef = useRef(spKey);
  useEffect(() => {
    if (spKey === spKeyRef.current) return;
    spKeyRef.current = spKey;
    const parsed = parseBrowseParams(new URLSearchParams(spKey));
    setSource(parsed.source);
    setChannel(parsed.channel);
    setGenre(parsed.genre);
    setFlatCat(parsed.flatCat);
    setSt(parsed.st);
    setSort(parsed.sort);
    setPage(parsed.page);
    setGenresExpanded(false);
  }, [spKey]);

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
    (patch: Partial<SyncFields>) => {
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
      window.history.replaceState(null, "", `/browse${query}`);
      recordNonPlayPath(`/browse${query}`);
      // 同步 spKeyRef（用 URLSearchParams 与 searchParams.toString() 同口径），
      // 既跳过本次自触发，也确保随后点击导航「找剧」（/browse 无参）能识别为外部变更并复位筛选
      spKeyRef.current = new URLSearchParams(query).toString();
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
  const listKey = `${activeSource}|${reqCategory}|${reqGenre}|${sortKey}|${page}`;

  useEffect(() => {
    // 等来源元信息就绪再取列表，避免先按不适用的选项多打一次请求
    if (!meta) return;
    const q = new URLSearchParams({ page: String(page), sort: sortKey, source: activeSource });
    if (reqCategory) q.set("category", reqCategory);
    if (reqGenre) q.set("genre", reqGenre);
    // 先发的请求通过 AbortController 真实中止，后返回的过期响应一并丢弃
    let stale = false;
    const ctrl = new AbortController();
    api.get<CatalogResult>(`/api/catalog?${q}`, { signal: ctrl.signal })
      .then((r) => {
        if (stale) return;
        if (r.genres?.length && dynamicKey) {
          setGenreMap((prev) => ({ ...prev, [dynamicKey]: r.genres! }));
        }
        setResult({ key: listKey, items: r.items, hasMore: r.hasMore });
      })
      .catch(() => {
        if (!stale && !ctrl.signal.aborted) setResult({ key: listKey, items: [], hasMore: false });
      });
    return () => {
      stale = true;
      ctrl.abort();
    };
  }, [meta, activeSource, reqCategory, reqGenre, sortKey, page, listKey, dynamicKey]);

  // 取列表期间旧列表变淡，避免点了像没反应
  const hasMore = result?.hasMore ?? false;
  const loading = result?.key !== listKey;

  const list = useMemo(
    () =>
      (result?.items ?? []).filter(
        (d) =>
          st === "全部" ||
          (!d.statusUnknown && (st === "完结" ? d.status === "fin" : d.status === "serial")),
      ),
    [result, st],
  );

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
    if (n > page && !hasMore) {
      toast("已经是最后一页");
      return;
    }
    setPage(n);
    syncUrl({ page: n });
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

  const pages = page <= 2 ? [1, 2, 3] : [page - 1, page, page + 1];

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
      {/* 首次加载（元信息与列表均未返回）显示骨架；已有列表切筛选保持旧列表淡出提示 */}
      {result === null ? (
        <CardGridSkeleton count={12} />
      ) : !loading && result && result.items.length > 0 && list.length === 0 && st !== "全部" ? (
        <div className="emptyhint">当前页没有「{st}」剧集，可切换状态或翻页查看</div>
      ) : !loading && result && list.length === 0 ? (
        <div className="emptyhint">暂无剧集，可切换来源或筛选条件重试</div>
      ) : (
        <div className="grid" style={loading ? { opacity: 0.45 } : undefined}>
          {list.map((d) => (
            <Card key={`${d.source}-${d.id}`} d={d} />
          ))}
        </div>
      )}
      <div className="pgbar">
        <button
          className="pg"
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
        <button className="pg" onClick={() => goPage(page + 1)}>
          <Ic n="chevron-right" s={13} />
        </button>
      </div>
    </>
  );
}
