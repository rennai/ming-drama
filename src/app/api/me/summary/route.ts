import { and, count, eq, like } from "drizzle-orm";
import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api";
import { getDb } from "@/lib/db/client";
import { downloadHistory, favorites, watchHistory } from "@/lib/db/schema";
import { isFixedMode } from "@/lib/source";

/**
 * 「我的」页聚合计数（0003 计划 §2.1）：一次轻量 SQL（COUNT）替代原先 4 个全量列表请求，
 * 且不再触发任何上游网络请求（原先经 /api/favorites/calendar 会为缺失日期打上游）。
 * 本月上新数：真实模式按 favorites.publicDate 的当前 YYYY-MM 前缀统计；
 * 固定数据模式与原型/日历口径一致固定为 7。
 */
export const GET = withAuth(async ({ session }) => {
  const db = getDb();
  const uid = session.user.id;
  const now = new Date();
  const monthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}%`;

  const watching = db
    .select({ n: count() })
    .from(watchHistory)
    .where(and(eq(watchHistory.userId, uid), eq(watchHistory.done, false)))
    .get();
  const fav = db.select({ n: count() }).from(favorites).where(eq(favorites.userId, uid)).get();
  const newMonth = isFixedMode()
    ? { n: 7 }
    : db
        .select({ n: count() })
        .from(favorites)
        .where(and(eq(favorites.userId, uid), like(favorites.publicDate, monthPrefix)))
        .get();
  const dl = db.select({ n: count() }).from(downloadHistory).where(eq(downloadHistory.userId, uid)).get();

  return NextResponse.json({
    watchingCount: watching?.n ?? 0,
    favCount: fav?.n ?? 0,
    newMonthCount: newMonth?.n ?? 0,
    downloadCount: dl?.n ?? 0,
  });
});
