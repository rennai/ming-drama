import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, withAuth } from "@/lib/api";
import { getDb } from "@/lib/db/client";
import { watchHistory } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { getAdapter, isFixedMode } from "@/lib/source";
import { parseSeasonInfo } from "@/lib/source/sequel";
import { TtlCache } from "@/lib/source/ttl-cache";

const updateCheckCache = new TtlCache<number>(5 * 60_000, 256);
const MAX_BATCH_UPDATE_CHECK = 30;

const bodySchema = z.object({
  scope: z.enum(["all", "top-season", "unfinished", "exclude-low"]).default("all"),
  seriesIds: z.array(z.string()).optional(),
  source: z.string().optional(),
  items: z
    .array(z.object({ seriesId: z.string().min(1), source: z.string().optional() }))
    .optional(),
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
  if (parsed.data.items?.length) {
    const pairKeys = new Set(
      parsed.data.items.map((it) => (it.source ? `${it.source}:${it.seriesId}` : it.seriesId)),
    );
    rows = rows.filter(
      (r) => pairKeys.has(`${r.source}:${r.seriesId}`) || pairKeys.has(r.seriesId),
    );
  } else if (parsed.data.seriesIds?.length) {
    const ids = new Set(parsed.data.seriesIds);
    const src = parsed.data.source;
    rows = rows.filter((r) => ids.has(r.seriesId) && (!src || r.source === src));
  } else {
    // 批量检查更新时跳过已达总集数的完结剧，减少无效打官网
    rows = rows.filter((r) => !(r.totalEps > 0 && r.updatedEps >= r.totalEps));
    const scope = parsed.data.scope;
    const groupKeyOf = (r: (typeof rows)[number]) => {
      if (r.groupState === "independent") return `${r.source}:${r.seriesId}`;
      if (r.groupState === "confirmed" && r.groupKey) return `${r.source}:${r.groupKey}`;
      const { stem } = parseSeasonInfo(r.title);
      return stem.length >= 2 ? `${r.source}:${stem}` : `${r.source}:${r.seriesId}`;
    };
    const seasonOf = (r: (typeof rows)[number]) => parseSeasonInfo(r.title).season ?? 1;
    if (scope === "unfinished") rows = rows.filter((r) => !r.done);
    if (scope === "top-season") {
      // 只检查每组中季号最高的那季（同季号取 updatedEps 较高者）
      const top = new Map<string, (typeof rows)[number]>();
      for (const r of rows) {
        const key = groupKeyOf(r);
        const cur = top.get(key);
        if (!cur) {
          top.set(key, r);
          continue;
        }
        const sr = seasonOf(r);
        const sc = seasonOf(cur);
        if (sr > sc || (sr === sc && r.updatedEps > cur.updatedEps)) top.set(key, r);
      }
      const keep = new Set(Array.from(top.values()).map((r) => r.id));
      rows = rows.filter((r) => keep.has(r.id));
    }
    if (scope === "exclude-low") {
      // 排除低于最高季两季以上的低季
      const maxByGroup = new Map<string, number>();
      for (const r of rows) {
        const key = groupKeyOf(r);
        maxByGroup.set(key, Math.max(maxByGroup.get(key) ?? 1, seasonOf(r)));
      }
      rows = rows.filter((r) => {
        const max = maxByGroup.get(groupKeyOf(r)) ?? 1;
        return max - seasonOf(r) <= 2;
      });
    }
    rows = rows.slice(0, MAX_BATCH_UPDATE_CHECK);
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
    // 按各条记录自己的来源取详情（命中跨用户 5 分钟缓存时直接复用，免去重复请求与延时）
    const adapter = getAdapter(r.source);
    if (adapter) {
      const cacheKey = `${r.source}:${r.seriesId}`;
      const cached = !isFixedMode() ? updateCheckCache.peek(cacheKey) : undefined;
      if (cached !== undefined) {
        updated = cached;
      } else {
        if (!isFixedMode() && upstreamCalls > 0) {
          await new Promise((resolve) => setTimeout(resolve, 350));
        }
        upstreamCalls += 1;
        try {
          const d = await adapter.detail(r.seriesId);
          updated = d.summary.updatedEps;
          if (!isFixedMode()) updateCheckCache.set(cacheKey, updated);
        } catch (e) {
          failed = true;
          if (e instanceof Error && /WEB_RISK_CONTROL|WEB_HTTP_429/.test(e.message)) {
            riskBlocked = true;
          }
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
