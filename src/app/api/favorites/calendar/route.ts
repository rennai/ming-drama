import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { withAuth } from "@/lib/api";
import { getDb } from "@/lib/db/client";
import { favorites } from "@/lib/db/schema";
import { getAdapter, isFixedMode } from "@/lib/source";
import { TtlCache } from "@/lib/source/ttl-cache";
import { watchHistory } from "@/lib/db/schema";
import type { CalendarData, CalendarDay } from "@/lib/source/types";

/**
 * 上新日历：按月查看、按日分组、收录统计（design.md §5.8）。
 * 公开日期来自取源层公开数据；无日期的剧进「日期待提供区」。
 * 缺失日期的补查走受限并发池（并发 4），上游确认无日期的剧记入负缓存 30 分钟，
 * 避免每次进收藏页都重复打上游（0003 计划 §2.1）。
 */
const noPublicDateCache = new TtlCache<true>(30 * 60_000, 256);
export const GET = withAuth(async ({ req, session }) => {
  const rawMonth = req.nextUrl.searchParams.get("month");
  const month = rawMonth && /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : currentMonth();
  const rows = getDb()
    .select()
    .from(favorites)
    .where(eq(favorites.userId, session.user.id))
    .all();
  if (isFixedMode()) {
    // 固定数据模式：直接采用原型演示日历（含未收藏剧目，与原型页面一致）
    const { FIXED_RELEASE_DATES } = await import("@/lib/source/fixtures");
    const byDay = new Map<string, string[]>();
    for (const [id, date] of Object.entries(FIXED_RELEASE_DATES)) {
      if (!date.startsWith(month)) continue;
      const day = date.slice(8);
      byDay.set(day, [...(byDay.get(day) ?? []), id]);
    }
    const days: CalendarDay[] = Array.from(byDay.entries())
      .map(([day, ids]) => ({ day, seriesIds: ids }))
      .sort((a, b) => (a.day < b.day ? 1 : -1));
    const doneRows = getDb()
      .select({ id: watchHistory.id })
      .from(watchHistory)
      .where(and(eq(watchHistory.userId, session.user.id), eq(watchHistory.done, true)))
      .all();
    return NextResponse.json({
      month,
      days,
      pending: [],
      stats: { newCount: 7, favCount: rows.length, finishedCount: doneRows.length },
    });
  }
  const dayMap = new Map<string, string[]>();
  const pending: string[] = [];
  // 两阶段：先受限并发（并发 2）补齐缺失日期（跳过无日期的非红果源与负缓存，单次上限 20 部，遇风控即熔断本轮），再按月分组
  const missing = rows
    .filter((r) => r.source === "hongguo" && !r.publicDate && !noPublicDateCache.peek(`${r.source}:${r.seriesId}`))
    .slice(0, 20);
  let cursor = 0;
  let riskBlocked = false;
  await Promise.all(
    Array.from({ length: Math.min(2, missing.length) }, async () => {
      while (!riskBlocked && cursor < missing.length) {
        const r = missing[cursor++]!;
        // 上新日期按各条收藏自己的来源取
        const adapter = getAdapter(r.source);
        if (!adapter) continue;
        try {
          const date = await adapter.releaseDates(r.seriesId);
          if (date) {
            getDb()
              .update(favorites)
              .set({ publicDate: date })
              .where(and(eq(favorites.userId, session.user.id), eq(favorites.id, r.id)))
              .run();
            r.publicDate = date;
          } else {
            // 上游明确返回「无公开日期」才写负缓存
            noPublicDateCache.set(`${r.source}:${r.seriesId}`, true);
          }
        } catch (e) {
          if (e instanceof Error && /WEB_RISK_CONTROL|WEB_HTTP_429/.test(e.message)) {
            riskBlocked = true;
          }
          // 超时/网络抖动/5xx 属瞬时异常：不写负缓存，下次进页面重试
        }
      }
    }),
  );
  for (const r of rows) {
    const date = r.publicDate;
    if (!date || !date.startsWith(month)) continue;
    const list = dayMap.get(date.slice(8)) ?? [];
    list.push(r.seriesId);
    dayMap.set(date.slice(8), list);
  }
  for (const r of rows) {
    if (!r.publicDate) pending.push(r.title || r.seriesId);
  }
  const days: CalendarDay[] = Array.from(dayMap.entries())
    .map(([day, ids]) => ({ day, seriesIds: ids }))
    .sort((a, b) => (a.day < b.day ? 1 : -1));
  // 看完数来自观看记录（按剧 done）
  const doneRows = getDb()
    .select()
    .from(watchHistory)
    .where(and(eq(watchHistory.userId, session.user.id), eq(watchHistory.done, true)))
    .all();
  const data: CalendarData = {
    month,
    days,
    stats: {
      newCount: isFixedMode() ? 7 : days.reduce((n, d) => n + d.seriesIds.length, 0),
      favCount: rows.length,
      finishedCount: doneRows.length,
    },
  };
  return NextResponse.json({ ...data, pending });
});

function currentMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
