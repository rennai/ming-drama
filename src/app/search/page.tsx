"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { recordNonPlayPath, SiteShell } from "@/components/shell";
import { Card } from "@/components/cards";
import { Ic } from "@/components/icons";
import { useToast } from "@/components/providers";
import { api } from "@/lib/client";
import { buildSearchQuery, parseSearchQ } from "@/lib/url-params";
import { CardGridSkeleton } from "@/components/skeletons";
import type { SearchGroup, SeriesSummary } from "@/lib/source/types";

/**
 * 搜索（design.md §5.4）：多来源并发逐源上屏、搜索历史、热门搜索、联想词、链接/ID 粘贴解析。
 * 0001 计划 §2.3 状态闭环：搜索词同步 URL（?q=，清空时移除）；删空输入回历史/热词态；
 * 一键清空按钮；无历史时收敛展示；请求过期抛弃（stale guard）。
 */

export default function SearchPage() {
  return (
    <Suspense fallback={null}>
      <SearchInner />
    </Suspense>
  );
}

function SearchInner() {
  const router = useRouter();
  const toast = useToast();
  const searchParams = useSearchParams();
  const [q, setQ] = useState("");
  const [sub, setSub] = useState("");
  const [groups, setGroups] = useState<SearchGroup[]>([]);
  /** 仍在请求中的来源 id（底部状态行显示「来源名: 搜索中…」） */
  const [pendingSources, setPendingSources] = useState<string[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [hotwords, setHotwords] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // 请求递增序号：连续快速搜索时旧响应过期抛弃，不覆盖新词的结果
  const reqIdRef = useRef(0);
  // 在途搜索请求的取消器：新搜索/清空/外部导航/离页时中止（0003 审查 P0-4）
  const abortRef = useRef<AbortController | null>(null);

  // 当前启用的来源列表（顺序即配置优先级，主源红果最前）：逐源并发搜索用（0003 §2.2）
  const [sources, setSources] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    api.get<{ items: string[] }>("/api/me/search-history").then((r) => setHistory(r.items)).catch(() => {});
    api.get<{ hotwords: string[] }>("/api/search/hotwords").then((r) => setHotwords(r.hotwords)).catch(() => {});
    api
      .get<{ sources: { id: string; label: string }[] }>("/api/catalog/meta")
      .then((m) => setSources(m.sources.map((x) => ({ id: x.id, label: x.label }))))
      .catch(() => {});
  }, []);

  /** 把地址栏 ?q 同步成给定词（空词移除 ?q，不产生历史记录），并同步刷新非播放页路径记录 */
  const syncUrl = (kw: string) => {
    const query = buildSearchQuery(kw);
    window.history.replaceState(null, "", `/search${query}`);
    recordNonPlayPath(`/search${query}`);
    // 标记为内部触发：用 URLSearchParams 与 searchParams.toString() 对齐编码（含空格编为 +），不重复搜索
    spKeyRef.current = new URLSearchParams(query).toString();
  };

  const doSearch = (kw: string) => {
    const word = kw.trim();
    if (!word) return;
    const id = ++reqIdRef.current;
    // 中止上一轮在途请求，避免快速连搜/清空后旧响应与旧连接堆积（0003 审查 P0-4）
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setQ(word);
    setSub(word);
    setLoading(true);
    setGroups([]);
    syncUrl(word);
    api.post("/api/me/search-history", { keyword: word }).catch(() => {});
    // 真·多来源并发逐源上屏（0003 §2.2）：每个来源独立请求，最快来源先出图不被慢源阻塞；
    // 来源列表未就绪时回退单请求（后端并发全部来源）
    if (sources.length === 0) {
      api
        .get<{ groups: SearchGroup[] }>(`/api/search?q=${encodeURIComponent(word)}`, { signal: controller.signal })
        .then((r) => {
          if (id !== reqIdRef.current) return;
          setGroups(r.groups);
        })
        .catch(() => {
          if (id !== reqIdRef.current || controller.signal.aborted) return;
          setGroups([]);
        })
        .finally(() => {
          if (id !== reqIdRef.current) return;
          setLoading(false);
          refreshHistory();
        });
      return;
    }
    // 一次性登记全部在途来源（避免逐个 setState 多余重渲染）
    setPendingSources(sources.map((s) => s.id));
    let remaining = sources.length;
    for (const src of sources) {
      api
        .get<{ groups: SearchGroup[] }>(
          `/api/search?q=${encodeURIComponent(word)}&source=${encodeURIComponent(src.id)}`,
          { signal: controller.signal },
        )
        .then((r) => {
          if (id !== reqIdRef.current) return;
          const group = r.groups[0] ?? null;
          setGroups((prev) => mergeGroup(prev, group, sources));
        })
        .catch(() => {
          if (id !== reqIdRef.current || controller.signal.aborted) return;
          // 被取消的请求忽略；真实失败才标记该源 failed
          setGroups((prev) =>
            mergeGroup(prev, { source: src.id, sourceLabel: src.label, items: [], hasMore: false, failed: true }, sources),
          );
        })
        .finally(() => {
          if (id !== reqIdRef.current) return;
          remaining -= 1;
          setPendingSources((prev) => prev.filter((x) => x !== src.id));
          if (remaining <= 0) {
            setLoading(false);
            refreshHistory();
          }
        });
    }
  };

  /** 逐源结果合并：保持来源配置顺序（主源红果最前），只保留已返回的源 */
  const mergeGroup = (
    prev: SearchGroup[],
    group: SearchGroup | null,
    order: { id: string }[],
  ): SearchGroup[] => {
    const next = group ? [...prev.filter((g) => g.source !== group.source), group] : prev;
    const rank = new Map(order.map((x, i) => [x.id, i]));
    return [...next].sort((a, b) => (rank.get(a.source) ?? 99) - (rank.get(b.source) ?? 99));
  };

  const refreshHistory = () => {
    api.get<{ items: string[] }>("/api/me/search-history").then((r) => setHistory(r.items)).catch(() => {});
  };

  /** 清空搜索词并回到历史/热词态（输入框删空与一键清空共用） */
  const clearAll = () => {
    reqIdRef.current++; // 在途响应作废
    abortRef.current?.abort();
    setQ("");
    setSub("");
    setGroups([]);
    setPendingSources([]);
    setLoading(false);
    syncUrl("");
    inputRef.current?.focus();
  };

  // URL → 搜索状态：首次带 ?q= 进入时自动搜索；站内再次导航到 /search?q=…（外部变更）时
  // 响应式同步（重新搜索或清空回历史/热词态）。内部 syncUrl 自触发经 spKeyRef 跳过。
  // setState 放在下一 tick：避免 effect 内同步 setState（React 官方不建议的级联渲染）。
  const spKey = searchParams.toString();
  const spKeyRef = useRef("");
  useEffect(() => {
    if (spKey === spKeyRef.current) return;
    spKeyRef.current = spKey;
    const external = parseSearchQ(new URLSearchParams(spKey));
    const t = setTimeout(() => {
      if (external) {
        doSearch(external);
        return;
      }
      // 外部导航移除了 ?q：退出结果态回历史/热词区
      reqIdRef.current++;
      abortRef.current?.abort();
      setQ("");
      setSub("");
      setGroups([]);
      setPendingSources([]);
      setLoading(false);
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spKey]);

  // 仅桌面精细指针设备自动聚焦：移动端挂载时 autoFocus 易出现不弹软键盘的假聚焦态
  useEffect(() => {
    if (typeof window !== "undefined" && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
      inputRef.current?.focus();
    }
  }, []);

  // 离开页面：中止所有在途搜索请求
  useEffect(() => () => abortRef.current?.abort(), []);

  const onInput = (val: string) => {
    setQ(val);
    // 删空输入（含逐字删除）：立刻退出旧结果态，回到历史/热词区并移除 ?q
    if (val.trim() === "") {
      if (sub || groups.length > 0 || loading) {
        reqIdRef.current++;
        abortRef.current?.abort();
        setSub("");
        setGroups([]);
        setPendingSources([]);
        setLoading(false);
      }
      syncUrl("");
    }
  };

  const res: SeriesSummary[] = groups.flatMap((g) => g.items);
  const hot = hotwords.slice(0, 5);
  const trimmedQ = q.trim();
  const sugg = trimmedQ
    ? Array.from(
        new Set([
          ...[...history, ...hotwords].filter(
            (w) => w.toLowerCase().includes(trimmedQ.toLowerCase()) && w !== trimmedQ,
          ),
          trimmedQ,
        ]),
      ).slice(0, 6)
    : [];

  return (
    <SiteShell>
      <div className="sbig">
        <div className="swrap">
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => onInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && doSearch(q)}
            placeholder="全站多来源搜索…"
          />
          {q.length > 0 && (
            <button className="sclr" onClick={clearAll} aria-label="清空搜索词" title="清空">
              <Ic n="x" s={12} />
            </button>
          )}
        </div>
        <button onClick={() => doSearch(q)}>搜索</button>
      </div>
      {!sub ? (
        <>
          {history.length > 0 ? (
            <div className="frow" style={{ margin: "12px 0 12px" }}>
              <span className="fk">搜索历史</span>
              {history.slice(0, 6).map((w) => (
                <span key={w} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                  <button className="chip" onClick={() => doSearch(w)}>
                    {w}
                  </button>
                  <button
                    className="x"
                    onClick={() =>
                      api.del(`/api/me/search-history?keyword=${encodeURIComponent(w)}`).then(() =>
                        api.get<{ items: string[] }>("/api/me/search-history").then((r) => setHistory(r.items)),
                      )
                    }
                  >
                    <Ic n="x" s={11} />
                  </button>
                </span>
              ))}
              <button
                className="x"
                onClick={() =>
                  api.del("/api/me/search-history").then(() => setHistory([])).catch(() => {})
                }
              >
                清空
              </button>
            </div>
          ) : (
            <div className="frow" style={{ margin: "12px 0 12px" }}>
              <span className="fk">搜索历史</span>
              <span className="dimnote">暂无搜索历史</span>
            </div>
          )}
          <div className="frow" style={{ marginBottom: 12 }}>
            <span className="fk">热门搜索</span>
            {hot.map((w) => (
              <button key={w} className="chip" onClick={() => doSearch(w)}>
                {w}
              </button>
            ))}
          </div>
          {trimmedQ && (
            <div className="frow" style={{ marginBottom: 12 }}>
              <span className="fk">联想词</span>
              {sugg.map((w) => (
                <button key={w} className="chip" onClick={() => doSearch(w)}>
                  {w}
                </button>
              ))}
            </div>
          )}
          <div className="frow" style={{ marginBottom: 12 }}>
            <span className="fk">链接/ID</span>
            <button
              className="chip"
              onClick={async () => {
                try {
                  const text = await navigator.clipboard.readText();
                  const m = text.match(/(\d{6,})/);
                  if (m) {
                    router.push(`/series/${m[1]}`);
                    return;
                  }
                  const kw = text.trim();
                  if (kw) doSearch(kw.slice(0, 60));
                  else toast("剪贴板没有可解析的内容");
                } catch {
                  toast("读取剪贴板失败(浏览器权限)");
                }
              }}
            >
              <Ic n="clipboard" s={12} /> 粘贴链接或 ID 解析
            </button>
          </div>
          <div className="dimnote" style={{ marginTop: 6 }}>
            多来源并发,逐源上屏{process.env.NEXT_PUBLIC_FIXED_DATA === "1" ? "(假数据)" : "(公开数据)"}
          </div>
        </>
      ) : (
        <>
          {/* 快源先出图（0003 审查 P0-4）：骨架只在「搜索中且尚无任何结果」时显示 */}
          {loading && res.length === 0 && (
            <CardGridSkeleton count={6} style={{ marginTop: 12 }} />
          )}
          {res.length > 0 && (
            <div className="grid" style={{ marginTop: 12 }}>
              {res.map((d) => (
                <Card key={`${d.source}-${d.id}`} d={d} />
              ))}
            </div>
          )}
          {!loading && res.length === 0 && (
            <div className="dimnote" style={{ marginTop: 12 }}>
              {groups.some((g) => g.failed) ? "部分来源失败;没有找到相关剧集" : "没有找到相关剧集"}
            </div>
          )}
          <div className="frow" style={{ marginTop: 14 }}>
            {groups.map((g) => (
              <span key={g.source} className="dimnote">
                {g.sourceLabel}: {g.failed ? "失败" : `${g.items.length} 条`}
              </span>
            ))}
            {pendingSources.map((sid) => {
              const label = sources.find((x) => x.id === sid)?.label ?? sid;
              return (
                <span key={sid} className="dimnote">
                  {label}: 搜索中…
                </span>
              );
            })}
          </div>
        </>
      )}
    </SiteShell>
  );
}
