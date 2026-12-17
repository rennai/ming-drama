import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, withAuth } from "@/lib/api";
import { getDb } from "@/lib/db/client";
import { watchHistory } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { getAdapter, isFixedMode } from "@/lib/source";

const bodySchema = z.object({
  scope: z.enum(["all", "top-season", "unfinished", "exclude-low"]).default("all"),
  seriesIds: z.array(z.string()).optional(),
});

/**
 * 批量检查更新：对比库内 updatedEps 与上游最新更新数，记红点（design.md §5.7）。
 * 范围偏好由客户端记住并在 body 传入；单条检测传 seriesIds。
 */
export const POST = withAuth(async ({ req, session }) => {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return jsonError("BAD_JSON", "请求体不是合法 JSON", 400);
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return jsonError("INVALID_PARAMS", "参数不合法", 400);

  const db = getDb();
  let rows = db
    .select()
    .from(watchHistory)
    .where(eq(watchHistory.userId, session.user.id))
    .all();
  if (parsed.data.seriesIds?.length) {
    const ids = new Set(parsed.data.seriesIds);
    rows = rows.filter((r) => ids.has(r.seriesId));
  } else {
    // 批量检查更新时跳过已达总集数的完结剧，减少无效打官网
    rows = rows.filter((r) => !(r.totalEps > 0 && r.updatedEps >= r.totalEps));
    const scope = parsed.data.scope;
    if (scope === "unfinished") rows = rows.filter((r) => !r.done);
    if (scope === "top-season") {
      // 只检查每组（groupKey 相同）中 updatedEps 最高的那季
      const top = new Map<string, typeof rows[number]>();
      for (const r of rows) {
        const key = r.groupKey ?? r.seriesId;
        const cur = top.get(key);
        if (!cur || r.updatedEps > cur.updatedEps) top.set(key, r);
      }
      const keep = new Set(Array.from(top.values()).map((r) => r.id));
      rows = rows.filter((r) => keep.has(r.id));
    }
    if (scope === "exclude-low") {
      // 排除低于最高季两季以上的低季
      const maxByGroup = new Map<string, number>();
      for (const r of rows) {
        const key = r.groupKey ?? r.seriesId;
        maxByGroup.set(key, Math.max(maxByGroup.get(key) ?? 0, r.updatedEps));
      }
      rows = rows.filter((r) => {
        const max = maxByGroup.get(r.groupKey ?? r.seriesId) ?? 0;
        return max - r.updatedEps <= 2;
      });
    }
  }

  const results: {
    seriesId: string;
    newEps: number;
    updatedEps: number;
    failed: boolean;
  }[] = [];
  const now = Date.now();
  let riskBlocked = false;
  let upstreamCalls = 0;
  for (const r of rows) {
    if (riskBlocked) {
      results.push({ seriesId: r.seriesId, newEps: 0, updatedEps: r.updatedEps, failed: true });
      continue;
    }
    let updated = r.updatedEps;
    let failed = false;
    // 按各条记录自己的来源取详情
    const adapter = getAdapter(r.source);
    if (adapter) {
      if (!isFixedMode() && upstreamCalls > 0) {
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
      upstreamCalls += 1;
      try {
        const d = await adapter.detail(r.seriesId);
        updated = d.summary.updatedEps;
      } catch (e) {
        failed = true;
        if (e instanceof Error && /WEB_RISK_CONTROL|WEB_HTTP_429/.test(e.message)) {
          riskBlocked = true;
        }
      }
    }
    const newEps = Math.max(0, updated - r.updatedEps);
    if (newEps > 0) {
      db.update(watchHistory)
        .set({ updatedEps: updated, redDots: r.redDots + newEps })
        .where(and(eq(watchHistory.id, r.id), eq(watchHistory.userId, session.user.id)))
        .run();
    }
    // 无新集时不改 updatedAt（保持「最近观看时间」语义，避免页面浏览污染时间线）
    results.push({ seriesId: r.seriesId, newEps, updatedEps: updated, failed });
  }
  return NextResponse.json({ checkedAt: now, results });
});
