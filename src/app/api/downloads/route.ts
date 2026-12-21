import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { withAuth } from "@/lib/api";
import { getDb } from "@/lib/db/client";
import { downloadHistory } from "@/lib/db/schema";

/** 下载历史：记录每笔取链/下载发起（design.md §5.9；无队列/暂停/重试） */
export const GET = withAuth(async ({ req, session }) => {
  const series =
    req.nextUrl.searchParams.get("series") ?? req.nextUrl.searchParams.get("seriesId");
  const rawLimit = Number(req.nextUrl.searchParams.get("limit"));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.floor(rawLimit)) : 500;
  const db = getDb();
  const rows = series
    ? db
        .select()
        .from(downloadHistory)
        .where(
          and(
            eq(downloadHistory.userId, session.user.id),
            eq(downloadHistory.seriesId, series),
          ),
        )
        .orderBy(desc(downloadHistory.createdAt))
        .limit(limit)
        .all()
    : db
        .select()
        .from(downloadHistory)
        .where(eq(downloadHistory.userId, session.user.id))
        .orderBy(desc(downloadHistory.createdAt))
        .limit(limit)
        .all();
  return NextResponse.json({ items: rows });
});

/** 清除记录（可按剧清除；全部清除不传 seriesId） */
export const DELETE = withAuth(async ({ req, session }) => {
  const seriesId = req.nextUrl.searchParams.get("seriesId");
  const db = getDb();
  if (seriesId) {
    db.delete(downloadHistory).where(
      and(
        eq(downloadHistory.userId, session.user.id),
        eq(downloadHistory.seriesId, seriesId),
      ),
    ).run();
  } else {
    db.delete(downloadHistory).where(eq(downloadHistory.userId, session.user.id)).run();
  }
  return NextResponse.json({ ok: true });
});
