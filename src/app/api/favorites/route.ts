import { NextResponse } from "next/server";
import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import { jsonError, withAuth } from "@/lib/api";
import { getDb } from "@/lib/db/client";
import { favorites, watchHistory } from "@/lib/db/schema";
import { getAdapter, isFixedMode } from "@/lib/source";
import { FIXED_DRAMAS } from "@/lib/source/fixtures";

/** 给收藏行补齐集数与状态：固定模式取夹具，真实模式参考观看记录，不额外打上游 */
function enrichRow(
  r: typeof favorites.$inferSelect,
  histByKey: Map<string, typeof watchHistory.$inferSelect>,
): typeof favorites.$inferSelect & { status: "fin" | "serial"; updatedEps: number; totalEps: number } {
  if (isFixedMode()) {
    const f = FIXED_DRAMAS.find((d) => d.id === r.seriesId);
    if (f) return { ...r, status: f.status, updatedEps: f.updatedEps, totalEps: f.totalEps };
  }
  const h = histByKey.get(`${r.source}:${r.seriesId}`);
  if (h && h.totalEps > 0) {
    const serial = h.updatedEps > 0 && h.updatedEps < h.totalEps;
    return {
      ...r,
      status: (serial ? "serial" : "fin") as "fin" | "serial",
      updatedEps: h.updatedEps || h.totalEps,
      totalEps: h.totalEps,
    };
  }
  return { ...r, status: "fin" as const, updatedEps: 0, totalEps: 0 };
}

/**
 * 收藏列表（design.md §5.8）：顺带补齐集数与状态。
 * 可选 ?seriesId=[&source=]：仅查单条并多返回 favorited 布尔（详情页/播放页收藏态查询用，
 * 消除全量拉表），不传时保持全量列表。
 */
export const GET = withAuth(async ({ req, session }) => {
  const db = getDb();
  const seriesId = req.nextUrl.searchParams.get("seriesId");
  const source = req.nextUrl.searchParams.get("source");
  if (seriesId) {
    const cond = source
      ? and(
          eq(favorites.userId, session.user.id),
          eq(favorites.seriesId, seriesId),
          eq(favorites.source, source),
        )
      : and(eq(favorites.userId, session.user.id), eq(favorites.seriesId, seriesId));
    const rows = db.select().from(favorites).where(cond).all();
    return NextResponse.json({ items: rows, favorited: rows.length > 0 });
  }
  const rows = db
    .select()
    .from(favorites)
    .where(eq(favorites.userId, session.user.id))
    .orderBy(asc(favorites.createdAt))
    .all();
  const histByKey = new Map(
    db
      .select()
      .from(watchHistory)
      .where(eq(watchHistory.userId, session.user.id))
      .all()
      .map((h) => [`${h.source}:${h.seriesId}`, h]),
  );
  const items = rows.map((r) => enrichRow(r, histByKey));
  return NextResponse.json({ items });
});

const bodySchema = z.object({
  seriesId: z.string().min(1),
  source: z.string().default("hongguo"),
  title: z.string().default(""),
  cover: z.string().default(""),
  tags: z.string().default(""),
});

/** 收藏 / 取消收藏（幂等切换） */
export const POST = withAuth(async ({ req, session }) => {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return jsonError("BAD_JSON", "请求体不是合法 JSON", 400);
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return jsonError("INVALID_PARAMS", "参数不合法", 400);
  const { seriesId, source, title, cover, tags } = parsed.data;
  const db = getDb();
  const where = and(
    eq(favorites.userId, session.user.id),
    eq(favorites.seriesId, seriesId),
    eq(favorites.source, source),
  );
  const existing = db.select().from(favorites).where(where).all();
  if (existing.length) {
    db.delete(favorites).where(where).run();
    return NextResponse.json({ favorited: false });
  }
  // 首次公开日期来自公开数据（design.md §5.8），按该剧自己的来源取
  const adapter = getAdapter(source);
  let publicDate: string | null = null;
  if (adapter) {
    publicDate = await adapter.releaseDates(seriesId).catch(() => null);
  }
  db.insert(favorites)
    .values({
      userId: session.user.id,
      seriesId,
      source,
      title: title || seriesId,
      cover,
      tags,
      publicDate,
      createdAt: Date.now(),
    })
    .onConflictDoNothing()
    .run();
  return NextResponse.json({ favorited: true });
});

/** 移除单条（与 POST 取消等效，语义显式） */
export const DELETE = withAuth(async ({ req, session }) => {
  const seriesId = req.nextUrl.searchParams.get("seriesId") ?? "";
  const source = req.nextUrl.searchParams.get("source") ?? "hongguo";
  if (!seriesId) return NextResponse.json({ error: "INVALID_PARAMS" }, { status: 400 });
  getDb()
    .delete(favorites)
    .where(
      and(
        eq(favorites.userId, session.user.id),
        eq(favorites.seriesId, seriesId),
        eq(favorites.source, source),
      ),
    )
    .run();
  return NextResponse.json({ ok: true });
});
