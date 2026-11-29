"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { SiteShell } from "@/components/shell";
import { Badge } from "@/components/cards";
import { Ic } from "@/components/icons";
import { PosterImg } from "@/components/poster-img";
import { CardGridSkeleton } from "@/components/skeletons";
import { useToast } from "@/components/providers";
import { api, withSource } from "@/lib/client";
import type { CalendarData, SeriesSummary } from "@/lib/source/types";
import type { favorites } from "@/lib/db/schema";

type FavRow = typeof favorites.$inferSelect & {
  status?: "fin" | "serial";
  updatedEps?: number;
  totalEps?: number;
};

/** 收藏与上新（design.md §5.8）：收藏列表 + 按月上新日历 + 收录统计 */

function shiftMonth(ym: string, delta: number): string {
  const [yStr, mStr] = ym.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  if (!y || !m) return ym;
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export default function FavoritesPage() {
  const router = useRouter();
  const toast = useToast();
  const go = (p: string) => router.push(p);
  const [rows, setRows] = useState<FavRow[]>([]);
  const [favLoaded, setFavLoaded] = useState(false);
  const [month, setMonth] = useState<string>("");
  const [cal, setCal] = useState<(CalendarData & { pending: string[] }) | null>(null);

  const loadFavs = useCallback(() => {
    api
      .get<{ items: FavRow[] }>("/api/favorites")
      .then((r) => setRows(r.items))
      .catch(() => {})
      .finally(() => setFavLoaded(true));
  }, []);

  const loadCal = useCallback((targetMonth?: string) => {
    const qs = targetMonth ? `?month=${encodeURIComponent(targetMonth)}` : "";
    api
      .get<CalendarData & { pending: string[] }>(`/api/favorites/calendar${qs}`)
      .then((c) => {
        setCal(c);
        if (!targetMonth && c.month) setMonth(c.month);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadFavs();
    loadCal();
  }, [loadFavs, loadCal]);

  const changeMonth = (delta: number) => {
    const base = month || cal?.month || "";
    if (!base) return;
    const next = shiftMonth(base, delta);
    setMonth(next);
    loadCal(next);
  };

  const asSummary = (r: FavRow): SeriesSummary => ({
    id: r.seriesId,
    source: r.source,
    title: r.title,
    cover: r.cover,
    tags: r.tags ? r.tags.split("·") : [],
    status: r.status ?? "fin",
    updatedEps: r.updatedEps ?? 0,
    totalEps: r.totalEps ?? 0,
    heat: "",
  });

  return (
    <SiteShell>
      <div className="frow" style={{ margin: "14px 0 10px" }}>
        <span className="dimnote">
          收藏 {rows.length} 部 · 本月上新 {cal?.stats.newCount ?? 0} 部 · 按剧聚合
        </span>
      </div>
      {!favLoaded && rows.length === 0 ? (
        <CardGridSkeleton count={8} />
      ) : (
        <div className="grid">
        {rows.map((r) => (
          <div className="card" key={r.id} onClick={() => go(withSource(`/series/${r.seriesId}`, r.source))}>
            <div className="cv">
              <PosterImg src={r.cover} alt={r.title} />
              <Badge d={asSummary(r)} />
            </div>
            <b>{r.title}</b>
            <span>
              <span>{r.tags || r.publicDate || ""}</span>
              <span
                className="hp"
                onClick={(e) => {
                  e.stopPropagation();
                  api
                    .del(
                      `/api/favorites?seriesId=${encodeURIComponent(r.seriesId)}&source=${encodeURIComponent(r.source)}`,
                    )
                    .then(() => {
                      loadFavs();
                      loadCal(month || undefined);
                      toast("已移除收藏");
                    })
                    .catch(() => toast("移除失败"));
                }}
              >
                移除
              </span>
            </span>
          </div>
        ))}
        {favLoaded && rows.length === 0 && <div className="dimnote">还没有收藏;在详情页点「收藏」即可加入</div>}
        </div>
      )}
      <div className="sec">
        <div className="sechead">
          <h3>上新日历 · {cal?.month ?? month}</h3>
          <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
            <button className="chip" onClick={() => changeMonth(-1)} aria-label="上一月">
              <Ic n="chevron-left" s={12} /> 上月
            </button>
            <button className="chip" onClick={() => changeMonth(1)} aria-label="下一月">
              下月 <Ic n="chevron-right" s={12} />
            </button>
          </div>
        </div>
        {(cal?.days ?? []).length === 0 && (
          <div className="dimnote" style={{ padding: "8px 0" }}>
            本月暂无已公开日期的收藏上新记录
          </div>
        )}
        {(cal?.days ?? []).map(({ day, seriesIds }) => (
          <div className="calrow" key={day}>
            <span className="day">{day}</span>
            <div className="dthumbs">
              {seriesIds.map((id) => {
                const r = rows.find((x) => x.seriesId === id);
                return (
                  <PosterImg
                    key={id}
                    src={r?.cover ?? ""}
                    alt={r?.title ?? id}
                    onClick={() => go(withSource(`/series/${id}`, r?.source))}
                  />
                );
              })}
            </div>
            <span className="dimnote">首次公开 {seriesIds.length} 部</span>
          </div>
        ))}
        {(cal?.pending?.length ?? 0) > 0 && (
          <div className="dimnote" style={{ marginTop: 8 }}>
            公开日期待提供：{cal?.pending.join("、")}
          </div>
        )}
        <div className="dimnote" style={{ marginTop: 12 }}>
          收录统计:本月上新 {cal?.stats.newCount ?? 0} 部 · 收藏 {cal?.stats.favCount ?? 0} 部 · 看完{" "}
          {cal?.stats.finishedCount ?? 0} 部 · 公开日期来自上游公开数据
        </div>
      </div>
    </SiteShell>
  );
}
