"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { SiteShell } from "@/components/shell";
import { PosterImg } from "@/components/poster-img";
import { ListRowsSkeleton } from "@/components/skeletons";
import { useToast } from "@/components/providers";
import { api, withSource } from "@/lib/client";
import type { downloadHistory } from "@/lib/db/schema";

type DlRow = typeof downloadHistory.$inferSelect;

/** 下载历史（design.md §5.9）：每笔取链/下载发起记录;可按剧筛选、清除;无队列/暂停/重试 */

function dlTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (d.toDateString() === yest.toDateString()) return "昨天";
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export default function DownloadsPage() {
  const router = useRouter();
  const toast = useToast();
  const [rows, setRows] = useState<DlRow[]>([]);
  const [dlLoaded, setDlLoaded] = useState(false);
  const [f, setF] = useState("全部");

  const load = useCallback(
    () =>
      api
        .get<{ items: DlRow[] }>("/api/downloads")
        .then((r) => setRows(r.items))
        .catch(() => {})
        .finally(() => setDlLoaded(true)),
    [],
  );

  useEffect(() => {
    load();
  }, [load]);

  const titles = Array.from(new Set(rows.map((r) => r.seriesTitle)));
  const list = rows.filter((r) => f === "全部" || r.seriesTitle === f);

  return (
    <SiteShell>
      <div className="frow" style={{ margin: "14px 0 8px" }}>
        <button className={"chip" + (f === "全部" ? " on" : "")} onClick={() => setF("全部")}>
          全部
        </button>
        {titles.map((t) => (
          <button key={t} className={"chip" + (f === t ? " on" : "")} onClick={() => setF(t)}>
            {t}
          </button>
        ))}
        <button
          className="chip"
          style={{ marginLeft: "auto" }}
          onClick={() => {
            const tasks =
              f === "全部"
                ? [api.del("/api/downloads")]
                : Array.from(new Set(rows.filter((r) => r.seriesTitle === f).map((r) => r.seriesId))).map(
                    (id) => api.del(`/api/downloads?seriesId=${encodeURIComponent(id)}`),
                  );
            Promise.all(tasks)
              .then(load)
              .then(() => toast(f === "全部" ? "已清除全部记录" : "已清除该筛选记录"))
              .catch(() => toast("清除失败，请重试"));
          }}
        >
          清除记录
        </button>
      </div>
      {!dlLoaded && rows.length === 0 && <ListRowsSkeleton count={4} />}
      {list.map((r) => (
        <div className="lrow" key={r.id}>
          <div className="thumb" onClick={() => router.push(withSource(`/series/${r.seriesId}`, r.source))}>
            <PosterImg src={r.cover} alt={r.seriesTitle} />
          </div>
          <div className="li">
            <b>
              {r.seriesTitle} · 第 {r.ep} 集
            </b>
            <div className="m2">
              <span>清晰度 {r.quality}</span>
              <span>{dlTime(r.createdAt)}</span>
              <span>文件名 {r.fileName}</span>
            </div>
            {r.status === "failed" && (
              <div className="m2" style={{ color: "var(--status-hot-text)" }}>
                {r.reason ?? "失败"}
              </div>
            )}
          </div>
          <div className="acts">
            {r.status !== "failed" ? (
              <span className="bdg free" style={{ position: "static" }}>
                已发起下载
              </span>
            ) : (
              <span className="bdg up" style={{ position: "static" }}>
                失败
              </span>
            )}
          </div>
        </div>
      ))}
      {dlLoaded && list.length === 0 && <div className="dimnote" style={{ marginTop: 12 }}>还没有下载发起记录</div>}
    </SiteShell>
  );
}
