import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { jsonError, withAuth } from "@/lib/api";
import { getDb, getSqlite } from "@/lib/db/client";
import { searchHistory } from "@/lib/db/schema";

/** 个人搜索历史：点词回填、单条删除、清空（design.md §5.4，按用户隔离） */
export const GET = withAuth(async ({ session }) => {
  const rows = getDb()
    .select()
    .from(searchHistory)
    .where(eq(searchHistory.userId, session.user.id))
    .orderBy(desc(searchHistory.createdAt))
    .limit(20)
    .all();
  return NextResponse.json({ items: rows.map((r) => r.keyword) });
});

const bodySchema = z.object({ keyword: z.string().min(1).max(120) });

/** 记录搜索词（去重，更新时间） */
export const POST = withAuth(async ({ req, session }) => {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return jsonError("BAD_JSON", "请求体不是合法 JSON", 400);
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return jsonError("INVALID_PARAMS", "参数不合法", 400);
  const kw = parsed.data.keyword;
  const db = getDb();
  db.insert(searchHistory)
    .values({ userId: session.user.id, keyword: kw, createdAt: Date.now() })
    .onConflictDoUpdate({
      target: [searchHistory.userId, searchHistory.keyword],
      set: { createdAt: Date.now() },
    })
    .run();
  getSqlite()
    .prepare(
      `DELETE FROM search_history
        WHERE user_id = ?
          AND id NOT IN (
            SELECT id FROM search_history
             WHERE user_id = ?
             ORDER BY created_at DESC, id DESC
             LIMIT 50
          )`,
    )
    .run(session.user.id, session.user.id);
  return NextResponse.json({ ok: true });
});

/** 删除：?keyword= 单条；不带参数清空 */
export const DELETE = withAuth(async ({ req, session }) => {
  const kw = req.nextUrl.searchParams.get("keyword");
  const db = getDb();
  if (kw) {
    db.delete(searchHistory).where(
      and(eq(searchHistory.userId, session.user.id), eq(searchHistory.keyword, kw)),
    ).run();
  } else {
    db.delete(searchHistory).where(eq(searchHistory.userId, session.user.id)).run();
  }
  return NextResponse.json({ ok: true });
});
