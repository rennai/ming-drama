"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { favCache, writeDetailCache } from "@/lib/media/play-detail-cache";
import { preparePlayLink } from "@/lib/media/play-link-client";
import { PlayLinkStatus } from "@/components/play-link-status";
import { SiteShell } from "@/components/shell";
import { Modal } from "@/components/modal";
import { EpGrid, EpSelectBar } from "@/components/cards";
import { Ic } from "@/components/icons";
import { PosterImg } from "@/components/poster-img";
import { SeriesDetailSkeleton } from "@/components/skeletons";
import { useSession, useToast } from "@/components/providers";
import { api, routeId, withSource } from "@/lib/client";
import { getSeriesPlayPref, patchSeriesPlayPref, seriesPrefKey } from "@/lib/series-play-prefs";
import type { DownloadItem, SeriesDetail } from "@/lib/source/types";
import { saveMedia } from "@/lib/media/save";

/** 剧集详情（design.md §5.5）：元信息、选集与选择模式、按所选直接下载、收藏、系列剧 */

interface Detail extends SeriesDetail {
  publicData: {
    score: number | null;
    scoreCount: string;
    likes: string;
    firstPublicDate: string | null;
  };
}

/** 详情失败原因转用户可读文案（WEB_HTTP_404=官网侧不存在/已下架；其余按类映射） */
function friendlyDetailError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/WEB_RISK_CONTROL/.test(m)) return "红果官网触发风控验证，请稍后重试或更换出口网络";
  if (/WEB_HTTP_404/.test(m)) return "该剧在红果官网不存在或已下架";
  if (/WEB_HTTP_429/.test(m)) return "红果官网限流，请稍后重试";
  if (/WEB_HTTP_5|HTTP_5/.test(m)) return "红果官网暂时不可用，请稍后重试";
  if (/限流|不可用|不存在|下架|风控/.test(m)) return m;
  return "详情获取失败，请重试";
}

/** 规范化系列剧列表项的热度文案；空/占位符或与集数重复的状态文案返回空串 */
function formatSeriesHeat(heat: string): string {
  const t = heat.trim();
  if (!t || t === "—" || t === "-") return "";
  if (/^[\d.]+[万亿]?$/.test(t)) return `${t}热度`;
  if (/(?:全|共|更新至)\s*\d+\s*集|^(?:完结|已完结|连载中?)$/.test(t)) return "";
  return t;
}

export default function SeriesPage() {
  const router = useRouter();
  const toast = useToast();
  const { prefs } = useSession();
  // 非首个来源的剧集，地址上带 ?source=：详情、取链等接口据此选来源，站内跳转继续带着
  const source = useSearchParams().get("source") ?? undefined;
  const activeSource = source ?? "hongguo";
  const [opening, startOpening] = useTransition();
  // 剧号必须取自路由参数：window.location 在客户端导航 transition 中尚未切换，
  // 会短暂解析出默认剧号并发出 /api/series/2 寄生请求（2026-11-24 实测根因）
  const routeParams = useParams<{ id: string }>();
  const sid = routeId(routeParams?.id);

  const [d, setD] = useState<Detail | null>(null);
  const [exp, setExp] = useState(false);
  const [fav, setFav] = useState<boolean | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const prefKey = seriesPrefKey(sid, source);
  const [qState, setQState] = useState<{ key: string; value: string | null }>(() => ({
    key: prefKey,
    value: getSeriesPlayPref(prefKey).quality ?? null,
  }));
  const qOverride = qState.key === prefKey ? qState.value : (getSeriesPlayPref(prefKey).quality ?? null);
  const q = qOverride ?? prefs.defaultQuality ?? "auto";
  const openEpisode = (ep: number, id = sid, src = source) => {
    const targetKey = seriesPrefKey(id, src);
    const sameSeries = targetKey === prefKey;
    if (sameSeries && d) {
      writeDetailCache(targetKey, d);
      if (fav !== null) favCache.set(targetKey, fav);
    }
    const quality = sameSeries ? q : getSeriesPlayPref(targetKey).quality ?? prefs.defaultQuality ?? "auto";
    preparePlayLink(id, ep, quality, src);
    startOpening(() => router.push(withSource(`/play/${id}/${ep}`, src)));
  };
  const selectQuality = (next: string) => {
    patchSeriesPlayPref(prefKey, { quality: next });
    setQState({ key: prefKey, value: next });
  };
  const [tick, setTick] = useState(0);
  const seqKey = `${activeSource}:${sid}:${tick}`;
  const [seqState, setSeqState] = useState<{
    key: string;
    items: SeriesDetail["summary"][];
    done: boolean;
  }>({ key: "", items: [], done: false });
  const seq = seqState.key === seqKey ? seqState.items : [];
  const seqLoading = !sid || seqState.key !== seqKey || !seqState.done;
  const [hist, setHist] = useState<{ ep: number; pos: number } | null>(null);
  const [seqOpen, setSeqOpen] = useState(false);
  const [dlBusy, setDlBusy] = useState(false);
  const [dlProg, setDlProg] = useState<{ done: number; total: number } | null>(null);
  const [err, setErr] = useState("");
  const downloadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    downloadAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    if (!sid) return; // 路由参数未就绪时不发请求
    // 并行拉数（0003 计划 §2.1）：详情、收藏态、观看进度互不等待；系列剧改为点开弹层时懒加载，减少无效搜网页请求
    let cancelled = false;
    api
      .get<Detail>(withSource(`/api/series/${sid}`, source))
      .then((r) => {
        if (!cancelled) setD(r);
      })
      .catch((e) => {
        if (!cancelled) setErr(friendlyDetailError(e));
      });
    api
      .get<{ items: { seriesId: string; source: string }[]; favorited?: boolean }>(
        `/api/favorites?seriesId=${encodeURIComponent(sid)}&source=${encodeURIComponent(activeSource)}`,
      )
      .then((f) => {
        if (!cancelled) setFav(f.favorited ?? f.items.some((x) => x.seriesId === sid && x.source === activeSource));
      })
      .catch(() => {
        if (!cancelled) setFav(false);
      });
    api
      .get<{ items: { seriesId: string; source: string; lastEp: number; positionSec: number }[] }>(
        `/api/history?seriesId=${encodeURIComponent(sid)}&source=${encodeURIComponent(activeSource)}`,
      )
      .then((h) => {
        if (cancelled) return;
        const row = h.items.find((x) => x.seriesId === sid && x.source === activeSource);
        setHist(row && row.lastEp > 0 ? { ep: row.lastEp, pos: row.positionSec } : null);
      })
      .catch(() => {
        if (!cancelled) setHist(null);
      });
    return () => {
      cancelled = true;
    };
  }, [sid, source, activeSource, tick]);

  useEffect(() => {
    if (!seqOpen || !sid || seqState.key === seqKey) return;
    let cancelled = false;
    api
      .get<{ items: SeriesDetail["summary"][] }>(withSource(`/api/series/${sid}/sequel`, source))
      .then((s) => {
        if (!cancelled) setSeqState({ key: seqKey, items: s.items, done: true });
      })
      .catch(() => {
        if (!cancelled) setSeqState({ key: seqKey, items: [], done: true });
      });
    return () => {
      cancelled = true;
    };
  }, [seqOpen, sid, source, seqKey, seqState.key]);

  if (!d)
    return (
      <SiteShell>
        {err ? (
          <div className="dimnote" style={{ marginTop: "calc(20px + var(--sat))" }}>
            {err}
            <div style={{ marginTop: 12 }}>
              <button
                className="btn pri"
                onClick={() => {
                  setErr("");
                  setTick((t) => t + 1);
                }}
              >
                重试
              </button>
            </div>
          </div>
        ) : (
          /* 骨架屏：同时含移动端 .mhero 大图骨架与宽屏双栏骨架（纯 CSS shimmer，0002 §2.4） */
          <SeriesDetailSkeleton />
        )}
      </SiteShell>
    );

  const serial = d.summary.status === "serial";
  // 上次看到的集：来自个人观看历史；没看过为 0——文案不显示、网格不标、播放从头开始
  const cur = hist?.ep ?? 0;
  // 续播集不可播（如河马付费集）时退到最后一个可播集，避免主按钮直接撞进付费集
  const lastPlayable = d.episodes.filter((e) => !e.locked).map((e) => e.ep).pop() ?? 1;
  const firstPlayEp =
    cur > 0 && d.episodes.find((e) => e.ep === cur)?.locked ? lastPlayable : cur > 0 ? cur : 1;
  const playLabel = cur > 0 ? `续播第 ${firstPlayEp} 集` : "立即播放";
  // 下载进行中的按钮文案：取地址阶段与逐集保存阶段（宽窄两操作按钮共用）
  const dlLabel = dlBusy ? (dlProg ? `下载中 ${dlProg.done}/${dlProg.total}…` : "取下载地址…") : null;
  const toggleFav = () => {
    api
      .post<{ favorited: boolean }>("/api/favorites", {
        seriesId: sid,
        source: d.summary.source,
        title: d.summary.title,
        cover: d.summary.cover,
        tags: d.summary.tags.join("·"),
      })
      .then((r) => {
        setFav(r.favorited);
        toast(r.favorited ? "已加入收藏" : "已取消收藏");
      })
      .catch(() => {});
  };
  // 选择模式：开启后点选某集或按住滑动画一段；再点一次「选择」退出并清空所有选集
  const toggleSelecting = () => {
    if (selecting) setSel(new Set());
    setSelecting(!selecting);
  };
  // 下载进行中的即时反馈：按钮禁用防重复点，文案走 取地址…→逐集进度→完成提示
  const download = async (eps: number[]) => {
    downloadAbortRef.current?.abort();
    const controller = new AbortController();
    downloadAbortRef.current = controller;
    setDlBusy(true);
    setDlProg(null);
    try {
      const r = await api.post<{ items: DownloadItem[] }>(
        withSource(`/api/series/${sid}/download`, source),
        { eps, quality: q, seriesTitle: d.summary.title },
      );
      if (controller.signal.aborted) return;
      // 加密的先在本机解密再保存；逐集进行，免得同时解密多集占满内存（行为规格 §13.5）
      const ready = r.items.filter((it) => it.ok && it.url);
      const locked = ready.filter((it) => it.key).length;
      if (locked) toast(`有 ${locked} 集是加密流,正在逐集解密,请稍候…`);
      let okCount = 0;
      const isBatch = ready.length > 1;
      for (const [i, it] of ready.entries()) {
        if (controller.signal.aborted) return;
        setDlProg({ done: i + 1, total: ready.length });
        // 让出一帧：加密集解密本身有耗时自然会显示进度；未加密集保存是瞬时的，
        // 不让帧的话整个循环在微任务里跑完，React 只提交最终状态、进度一闪都不闪
        await new Promise((r) => requestAnimationFrame(r));
        if (controller.signal.aborted) return;
        const fail = await saveMedia(it, undefined, {
          signal: controller.signal,
          revokeDelayMs: isBatch ? 8_000 : 60_000,
        });
        if (controller.signal.aborted) return;
        if (fail) continue;
        okCount++;
        if (isBatch && i + 1 < ready.length) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 300);
            controller.signal.addEventListener(
              "abort",
              () => {
                clearTimeout(t);
                resolve();
              },
              { once: true },
            );
          });
        }
      }
      if (controller.signal.aborted) return;
      const failed = r.items.length - okCount;
      toast(`已发起 ${okCount} 个下载${failed ? `,${failed} 个失败` : ""}`);
    } catch {
      if (!controller.signal.aborted) toast("取下载地址失败,请重试");
    } finally {
      if (downloadAbortRef.current === controller) downloadAbortRef.current = null;
      if (!controller.signal.aborted) {
        setDlBusy(false);
        setDlProg(null);
      }
    }
  };
  // 下载选中：按选择模式勾选的集直接发起（清晰度用操作区 chip 选定的 q）；没勾选先提示
  const downloadSel = () => {
    if (dlBusy) return;
    if (sel.size === 0) {
      toast("先点「选择」勾选要下载的集");
      return;
    }
    void download([...sel].sort((a, b) => a - b));
  };

  return (
    <SiteShell>
      {opening && (
        <div className="pbusy" role="status" style={{ position: "fixed" }}>
          <PlayLinkStatus />
        </div>
      )}
      <div className="mhero">
        <PosterImg src={d.summary.cover} alt={d.summary.title} priority />
        <button className="dback" onClick={() => router.back()}>
          <Ic n="chevron-left" s={16} />
        </button>
      </div>
      {/* 宽屏返回：窄屏用海报上的 dback，宽屏侧栏形态在页头给一枚圆钮（原型同构） */}
      <button className="dtback" onClick={() => router.back()}>
        <Ic n="chevron-left" s={16} />
      </button>
      <div className="detail">
        <div className="lft">
          <div className="lb">
            <PosterImg src={d.summary.cover} alt={d.summary.title} priority />
          </div>
          <div className="btns">
            <button className="btn1" onClick={() => openEpisode(firstPlayEp)}>
              <Ic n="play" s={13} fill="currentColor" /> {playLabel}
            </button>
            <button className="btn2" onClick={downloadSel} disabled={dlBusy}>
              <Ic n="download" s={13} /> {dlLabel ?? `下载选中 · ${q === "auto" ? "自动" : q}`}
            </button>
            <button className="btn2" onClick={toggleFav}>
              <Ic n="heart" s={13} fill={fav ? "currentColor" : "none"} /> {fav ? "已收藏" : "收藏"}
            </button>
            <button className="btn2" onClick={() => setSeqOpen(true)}>
              系列剧
            </button>
          </div>
          <div className="qchips">
            {["自动", "1080P", "720P"].map((x) => (
              <button
                key={x}
                className={"chip" + (q === (x === "自动" ? "auto" : x) ? " on" : "")}
                onClick={() => selectQuality(x === "自动" ? "auto" : x)}
              >
                {x}
              </button>
            ))}
          </div>
        </div>
        <div className="rgt">
          <h2>{d.summary.title}</h2>
          <div className="dmeta">
            <span className="hp">
              <Ic n="flame" s={12} /> {d.summary.heat}
            </span>
            <span>{d.summary.tags.join("·")}</span>
            <span>
              {serial
                ? `更新至 ${d.summary.updatedEps} / ${d.summary.totalEps} 集`
                : `全 ${d.summary.totalEps} 集 · 完结`}
            </span>
            {d.publicData.score !== null && (
              <span className="hp">
                <Ic n="star" s={12} fill="currentColor" /> {d.publicData.score}
              </span>
            )}
            {d.publicData.likes && <span>{d.publicData.likes} 人在看</span>}
            {d.publicData.firstPublicDate && <span>首次公开 {d.publicData.firstPublicDate}</span>}
          </div>
          <div className="mact">
            <button className="bigplay" onClick={() => openEpisode(firstPlayEp)}>
              <Ic n="play" s={14} fill="currentColor" /> {playLabel}
            </button>
            {/* 窄屏清晰度：宽屏的在左列 .qchips（.mact 宽屏不显示），两处共用同一 q 状态 */}
            <div className="qchips">
              {["自动", "1080P", "720P"].map((x) => (
                <button
                  key={x}
                  className={"chip" + (q === (x === "自动" ? "auto" : x) ? " on" : "")}
                  onClick={() => selectQuality(x === "自动" ? "auto" : x)}
                >
                  {x}
                </button>
              ))}
            </div>
            <div className="rowbtns">
              <button onClick={toggleFav}>
                <Ic n="heart" s={13} fill={fav ? "currentColor" : "none"} /> {fav ? "已收藏" : "收藏"}
              </button>
              <button onClick={downloadSel} disabled={dlBusy}>
                <Ic n="download" s={13} /> {dlLabel ?? "下载选中"}
              </button>
              <button onClick={() => setSeqOpen(true)}>系列剧</button>
            </div>
          </div>
          <p className={"desc" + (exp ? "" : " clamp")} style={{ marginTop: 8 }} onClick={() => setExp(!exp)}>
            {d.desc || "暂无简介"}
            {exp ? <>　收起 <Ic n="chevron-up" s={12} style={{ verticalAlign: "-2px" }} /></> : <>　展开 <Ic n="chevron-down" s={12} style={{ verticalAlign: "-2px" }} /></>}
          </p>
          {serial && d.summary.totalEps > d.summary.updatedEps && (
            <div className="locktip">
              <Ic n="lock" s={13} style={{ flex: "none" }} /> 第 {d.summary.updatedEps + 1}–{d.summary.totalEps}{" "}
              集未更新;已更新集内如出现 ByteVC2 独占流,该集无法在浏览器播放,会明确提示
            </div>
          )}
          {d.episodes.some((e) => e.locked && e.lockedReason) && (
            <div className="locktip">
              <Ic n="lock" s={13} style={{ flex: "none" }} /> 置灰的集为付费/未解锁内容,本站无法播放,点击可查看原因
            </div>
          )}
          <div className="sec">
            <div className="sechead">
            <h3>选集</h3>
            {hist && (
              <span className="dimnote">
                上次看到第 {hist.ep} 集{hist.pos > 0 ? ` · 断点 ${fmtSec(hist.pos)}` : ""}
              </span>
            )}
            </div>
            <EpSelectBar d={d.summary} selecting={selecting} toggleSelecting={toggleSelecting} />
            <EpGrid
              d={{ episodes: d.episodes, totalEps: d.summary.totalEps }}
              cur={cur}
              goPlay={(e) => openEpisode(e)}
              selecting={selecting}
              sel={sel}
              setSel={setSel}
            />
          </div>
        </div>
      </div>
      {/* 系列剧弹层（宽屏居中、窄屏底抽屉） */}
      {seqOpen && (
        <Modal title="系列剧" className="modal-wide" onClose={() => setSeqOpen(false)}>
          {seqLoading && seq.length === 0 ? (
            <div className="emptyhint" style={{ padding: "16px 0" }}>
              正在查找系列剧…
            </div>
          ) : seq.length === 0 ? (
            <div className="emptyhint" style={{ padding: "16px 0" }}>
              未找到同系列剧集
            </div>
          ) : (
            <div>
              {seq.map((s) => {
                const epText = s.statusUnknown
                  ? s.totalEps > 0
                    ? `共 ${s.totalEps} 集`
                    : "未知状态"
                  : s.status === "serial"
                    ? s.updatedEps > 0
                      ? `更新至 ${s.updatedEps} 集`
                      : "连载"
                    : s.totalEps > 0
                      ? `全 ${s.totalEps} 集`
                      : "完结";
                const heatText = formatSeriesHeat(s.heat);
                const secondary = heatText || (s.tags.length > 0 ? s.tags.slice(0, 2).join("·") : "");
                return (
                  <div className="lrow seqrow" key={`${s.source}-${s.id}`}>
                    <div
                      className="thumb"
                      onClick={() => {
                        setSeqOpen(false);
                        router.push(withSource(`/series/${s.id}`, s.source));
                      }}
                    >
                      <PosterImg src={s.cover} alt={s.title} />
                    </div>
                    <div
                      className="li"
                      style={{ cursor: "pointer" }}
                      onClick={() => {
                        setSeqOpen(false);
                        router.push(withSource(`/series/${s.id}`, s.source));
                      }}
                    >
                      <b>{s.title}</b>
                      <div className="m2">
                        <span>{secondary ? `${epText} · ${secondary}` : epText}</span>
                      </div>
                    </div>
                    <div className="acts">
                      <button
                        className="btn pri"
                        onClick={() => {
                          setSeqOpen(false);
                          openEpisode(1, s.id, s.source);
                        }}
                      >
                        播放
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Modal>
      )}
    </SiteShell>
  );
}

/** 秒 → mm:ss（断点展示用） */
function fmtSec(s: number): string {
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
