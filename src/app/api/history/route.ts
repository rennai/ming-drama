import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api";
import { getDb } from "@/lib/db/client";
import { watchHistory } from "@/lib/db/schema";

/**
 * 历史播放：按剧聚合（design.md §5.7），数据与首页继续观看同源。
 * 可选 ?seriesId=[&source=]：精准查单条（详情页/播放页断点读取用，消除全量拉表），
 * 不传时保持全量列表，响应结构 { items } 向后兼容。
 */
export const GET = withAuth(async ({ req, session }) => {
  const seriesId = req.nextUrl.searchParams.get("seriesId");
  const source = req.nextUrl.searchParams.get("source");
  const db = getDb();
  if (seriesId) {
    const cond = source
      ? and(
          eq(watchHistory.userId, session.user.id),
          eq(watchHistory.seriesId, seriesId),
          eq(watchHistory.source, source),
        )
      : and(eq(watchHistory.userId, session.user.id), eq(watchHistory.seriesId, seriesId));
    const rows = db
      .select()
      .from(watchHistory)
      .where(cond)
      .orderBy(desc(watchHistory.updatedAt))
      .all();
    return NextResponse.json({ items: rows });
  }
  const rows = db
    .select()
    .from(watchHistory)
    .where(eq(watchHistory.userId, session.user.id))
    .orderBy(desc(watchHistory.updatedAt))
    .all();
  return NextResponse.json({ items: rows });
});

/** 单条移除（仅移除记录，design.md §5.7；传 source 时精准按来源删除） */
export const DELETE = withAuth(async ({ req, session }) => {
  const seriesId = req.nextUrl.searchParams.get("seriesId") ?? "";
  const source = req.nextUrl.searchParams.get("source");
  if (!seriesId) return NextResponse.json({ error: "INVALID_PARAMS" }, { status: 400 });
  const cond = source
    ? and(
        eq(watchHistory.userId, session.user.id),
        eq(watchHistory.seriesId, seriesId),
        eq(watchHistory.source, source),
      )
    : and(eq(watchHistory.userId, session.user.id), eq(watchHistory.seriesId, seriesId));
  getDb().delete(watchHistory).where(cond).run();
  return NextResponse.json({ ok: true });
});
