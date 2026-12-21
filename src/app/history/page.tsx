"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { SiteShell } from "@/components/shell";
import { Modal } from "@/components/modal";
import { Ic } from "@/components/icons";
import { PosterImg } from "@/components/poster-img";
import { ListRowsSkeleton } from "@/components/skeletons";
import { useSession, useToast } from "@/components/providers";
import { api, relTime, withSource } from "@/lib/client";
import type { watchHistory } from "@/lib/db/schema";
import { normalizeGroupKey } from "@/lib/source/sequel";

type HistRow = typeof watchHistory.$inferSelect;

/** 历史播放（design.md §5.7）：按剧聚合、进度筛选、批量检查更新、同剧分组、单条检测/移除 */

export default function HistoryPage() {
  const router = useRouter();
  const toast = useToast();
  const { prefs, setPrefs } = useSession();
  const go = (p: string) => router.push(p);
  const [rows, setRows] = useState<HistRow[]>([]);
  const [f, setF] = useState<"all" | "doing" | "done">("all");
  const [histLoaded, setHistLoaded] = useState(false);
  const [checking, setChecking] = useState(false);
  const checkingRef = useRef(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const load = useCallback(
    () =>
      api
        .get<{ items: HistRow[] }>("/api/history")
        .then((r) => setRows(r.items))
        .finally(() => setHistLoaded(true)),
    [],
  );

  const checkUpdate = useCallback(
    async (showToast: boolean, cb?: (n: number) => void) => {
      // 防并发重入：手动连点/定时轮询重叠时丢弃后续触发（避免多次并发上游扫描）
      if (checkingRef.current) return;
      checkingRef.current = true;
      setChecking(true);
      try {
        const r = await api.post<{ results: { newEps: number; failed: boolean }[] }>(
          "/api/history/check-update",
          { scope: prefs.checkUpdateScope ?? "all" },
        );
        const total = r.results.reduce((n, x) => n + x.newEps, 0);
        const failed = r.results.filter((x) => x.failed).length;
        cb?.(total);
        // toast 仅手动触发时弹出（挂载自动检测/定时轮询静默，不弹「检查完成」）
        if (showToast) {
          toast(`检查完成:新增 ${total} 集${failed ? `,${failed} 条检测失败` : ""}(红点已更新)`);
        }
        // 手动触发或检出更新都要刷新列表：自动检测查出新集时红点与集数同步上屏
        if (showToast || total > 0) {
          await load();
        }
      } catch {
        if (showToast) toast("检查更新失败");
      } finally {
        checkingRef.current = false;
        setChecking(false);
      }
    },
    [prefs.checkUpdateScope, toast, load],
  );

  useEffect(() => {
    load().catch(() => {});
    // 新集提醒：打开页面时检查 + 页面打开期间轮询（Web Notification）
    const notify = (n: number) => {
      if (n > 0 && prefs.notifyNewEp && typeof Notification !== "undefined") {
        if (Notification.permission === "granted") {
          new Notification("MingDrama 新集提醒", { body: `追的剧有 ${n} 集更新` });
        } else if (
          Notification.permission === "default" &&
          typeof navigator.userActivation !== "undefined" &&
          navigator.userActivation.hasBeenActive
        ) {
          Notification.requestPermission().catch(() => {});
        }
      }
    };
    const first = setTimeout(() => {
      checkUpdate(false, notify).catch(() => {});
    }, 0);
    const t = setInterval(() => {
      if (document.hidden) return;
      checkUpdate(false, notify).catch(() => {});
    }, 5 * 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const list = rows.filter((h) => f === "all" || (f === "doing" && !h.done) || (f === "done" && h.done));

  return (
    <SiteShell>
      <div className="frow" style={{ margin: "14px 0 8px" }}>
        {(
          [
            ["all", "全部"],
            ["doing", "未看完"],
            ["done", "已看完"],
          ] as const
        ).map(([k, n]) => (
          <button key={k} className={"chip" + (f === k ? " on" : "")} onClick={() => setF(k)}>
            {n}
          </button>
        ))}
        <button className="chip" style={{ marginLeft: "auto" }} disabled={checking} onClick={() => checkUpdate(true)}>
          {checking ? "检测中…" : "检查更新"}
        </button>
      </div>
      {!histLoaded && rows.length === 0 && <ListRowsSkeleton count={5} />}
      {list.map((h) => {
        const pc = h.durationSec > 0 ? Math.min(h.positionSec / h.durationSec, 1) : h.done ? 1 : 0;
        return (
          <div className="lrow" key={h.id}>
            <div className="thumb" onClick={() => go(withSource(`/play/${h.seriesId}/${h.lastEp}`, h.source))}>
              <PosterImg src={h.cover} alt={h.title} />
              {h.redDots > 0 ? <span className="bdg up">+{h.redDots} 新集</span> : null}
              {!h.done && (
                <div className="prog">
                  <i style={{ width: `${pc * 100}%` }} />
                </div>
              )}
            </div>
            <div className="li">
              <b>{h.title}</b>
              <div className="m2">
                <span>{h.done ? "已看完" : `看到第 ${h.lastEp} 集 / 共 ${h.totalEps} 集`}</span>
                {h.positionSec > 0 && !h.done && <span>断点 {fmtSec(h.positionSec)}</span>}
                <span>{relTime(h.updatedAt)}</span>
                {h.redDots > 0 ? <span style={{ color: "var(--status-hot-text)" }}>新增 {h.redDots} 集</span> : null}
                {h.groupState === "confirmed" ? <span>已归组</span> : null}
                {h.groupState === "independent" ? <span>独立显示</span> : null}
              </div>
              {!h.done && (
                <div className="mprog">
                  <i style={{ width: `${pc * 100}%` }} />
                </div>
              )}
            </div>
            <div className="acts">
              <button className="btn pri" onClick={() => go(withSource(`/play/${h.seriesId}/${h.lastEp}`, h.source))}>
                {h.done ? (
                  "重温"
                ) : (
                  <>
                    <Ic n="play" s={11} fill="currentColor" /> 续播
                  </>
                )}
              </button>
              <button
                className="btn ghost"
                onClick={() =>
                  api
                    .del(
                      `/api/history?seriesId=${encodeURIComponent(h.seriesId)}&source=${encodeURIComponent(h.source)}`,
                    )
                    .then(load)
                    .catch(() => toast("移除失败"))
                }
              >
                移除
              </button>
            </div>
          </div>
        );
      })}
      <div className="frow" style={{ marginTop: 10 }}>
        <span className="dimnote">按剧聚合 · 与首页继续观看同源</span>
        <button className="chip" style={{ marginLeft: "auto" }} onClick={() => setMoreOpen(true)}>
          更多
        </button>
      </div>
      {/* 更多操作弹层（宽屏居中、窄屏底抽屉）：范围偏好 / 单条检测 / 同剧分组 */}
      {moreOpen && (
        <Modal title="更多操作" onClose={() => setMoreOpen(false)}>
          <div className="frow">
            <span className="fk">检查范围</span>
            {(
              [
                ["all", "全部"],
                ["top-season", "最高季"],
                ["unfinished", "未看完"],
                ["exclude-low", "排除低季"],
              ] as const
            ).map(([k, n]) => (
              <button
                key={k}
                className={"chip" + ((prefs.checkUpdateScope ?? "all") === k ? " on" : "")}
                onClick={() => {
                  setPrefs({ checkUpdateScope: k });
                  toast(`已记住偏好：${n}`);
                }}
              >
                {n}
              </button>
            ))}
          </div>
          <div className="dimnote">折叠同剧低季：检查更新范围选「排除低季」即生效；分组决策保存在服务端。</div>
          {rows.length === 0 ? (
            <div className="emptyhint" style={{ padding: "12px 0" }}>
              暂无观看记录
            </div>
          ) : (
            <div className="sublist">
              {rows.map((h) => (
                <div key={h.id} className="subitem">
                  <div className="submeta">
                    <b>{h.title}</b>
                    <span>
                      {h.groupState === "confirmed"
                        ? `已归组（${h.groupKey ?? h.seriesId}）`
                        : h.groupState === "independent"
                          ? "独立显示"
                          : "自动分组"}
                    </span>
                  </div>
                  <div className="subacts">
                    <button
                      className="btn sm"
                      onClick={() =>
                        api
                          .post("/api/history/check-update", { seriesIds: [h.seriesId], source: h.source })
                          .then(() => load())
                          .then(() => toast(`已检测：${h.title}`))
                          .catch(() => toast("检测失败"))
                      }
                    >
                      单条检测
                    </button>
                    <button
                      className="btn sm"
                      onClick={() =>
                        api
                          .post("/api/history/group", {
                            seriesId: h.seriesId,
                            source: h.source,
                            action: "confirm",
                            groupKey: normalizeGroupKey(h.title, h.seriesId),
                          })
                          .then(load)
                          .then(() => toast("已确认归组"))
                          .catch(() => toast("操作失败"))
                      }
                    >
                      归组
                    </button>
                    <button
                      className="btn sm"
                      onClick={() =>
                        api
                          .post("/api/history/group", {
                            seriesId: h.seriesId,
                            source: h.source,
                            action: "independent",
                          })
                          .then(load)
                          .then(() => toast("已独立显示"))
                          .catch(() => toast("操作失败"))
                      }
                    >
                      独立
                    </button>
                    {h.groupState !== "auto" && (
                      <button
                        className="btn ghost sm"
                        onClick={() =>
                          api
                            .post("/api/history/group", {
                              seriesId: h.seriesId,
                              source: h.source,
                              action: "auto",
                            })
                            .then(load)
                            .then(() => toast("已恢复自动分组"))
                            .catch(() => toast("操作失败"))
                        }
                      >
                        恢复自动
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Modal>
      )}
    </SiteShell>
  );
}

function fmtSec(s: number): string {
  const m = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  return `${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}
