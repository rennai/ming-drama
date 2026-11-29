"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { SiteShell } from "@/components/shell";
import { Ic } from "@/components/icons";
import { useSession } from "@/components/providers";
import { api } from "@/lib/client";

interface MeSummary {
  watchingCount: number;
  favCount: number;
  newMonthCount: number;
  downloadCount: number;
}

/** 我的（design.md §4.3）：入口行 + 退出登录；超管底部见管理后台入口。
 *  计数走 /api/me/summary 单次 SQL 聚合（0003 计划 §2.1），不再发 4 个全量列表请求；入口行用原生 <Link>（prefetch 关闭）。 */

export default function MinePage() {
  const { me } = useSession();
  const [summary, setSummary] = useState<MeSummary | null>(null);

  useEffect(() => {
    api
      .get<MeSummary>("/api/me/summary")
      .then(setSummary)
      .catch(() => {});
  }, []);

  const rows: [string, string, string][] = [
    ["history", "历史播放", `按剧聚合 · ${summary?.watchingCount ?? 0} 部在看`],
    ["favorites", "收藏与上新", `收藏 ${summary?.favCount ?? 0} · 本月上新 ${summary?.newMonthCount ?? 0}`],
    ["downloads", "下载历史", `取链发起记录 ${summary?.downloadCount ?? 0} 条`],
    ["settings", "个人设置", "外观/播放/下载/账号"],
  ];
  const isAdmin = me?.user.role === "admin";

  return (
    <SiteShell>
      <div style={{ paddingTop: 12 }}>
        <div
          className="lrow"
          style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", borderRadius: 12, padding: "12px 14px", marginBottom: 12 }}
        >
          <span className="mava" style={{ width: 44, height: 44, fontSize: 18 }}>
            {(me?.user.name ?? "明").slice(0, 1)}
          </span>
          <div className="li">
            <b style={{ fontSize: 15 }}>{me?.user.name}</b>
            <div className="m2">
              <span>{isAdmin ? "超级管理员 · 自托管私人站" : "用户 · 自托管私人站"}</span>
            </div>
          </div>
          <div className="acts">
            <button
              className="btn ghost"
              onClick={async () => {
                await fetch("/api/auth/logout", { method: "POST" });
                window.location.href = "/login";
              }}
            >
              退出登录
            </button>
          </div>
        </div>
        {(isAdmin ? [...rows, ["admin", "管理后台", "用户/配置(仅超管)"] as [string, string, string]] : rows).map(
          ([p, n, d2]) => (
            <Link
              className="linkrow"
              key={p}
              href={p === "admin" ? "/admin/users" : `/${p}`}
              prefetch={false}
            >
              <b>{n}</b>
              <span className="dimnote" style={{ flex: 1 }}>
                {d2}
              </span>
              <Ic n="chevron-right" s={14} className="arr" />
            </Link>
          ),
        )}
        <div className="dimnote" style={{ textAlign: "center", marginTop: 8 }}>
          MingDrama · MIT · 服务器零视频流量
        </div>
      </div>
    </SiteShell>
  );
}
