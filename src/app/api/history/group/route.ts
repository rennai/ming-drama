import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, withAuth } from "@/lib/api";
import { getDb } from "@/lib/db/client";
import { watchHistory } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";

const bodySchema = z.object({
  seriesId: z.string().min(1),
  source: z.string().optional(),
  action: z.enum(["confirm", "independent", "auto"]),
  groupKey: z.string().optional(),
});

/** 同剧分组决策：确认归组 / 独立显示 / 恢复自动（design.md §5.7） */
export const POST = withAuth(async ({ req, session }) => {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return jsonError("BAD_JSON", "请求体不是合法 JSON", 400);
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return jsonError("INVALID_PARAMS", "参数不合法", 400);
  const { seriesId, source, action, groupKey } = parsed.data;
  const where = source
    ? and(
        eq(watchHistory.userId, session.user.id),
        eq(watchHistory.seriesId, seriesId),
        eq(watchHistory.source, source),
      )
    : and(eq(watchHistory.userId, session.user.id), eq(watchHistory.seriesId, seriesId));
  getDb()
    .update(watchHistory)
    .set({
      groupState: action,
      groupKey: action === "confirm" ? (groupKey ?? seriesId) : null,
    })
    .where(where)
    .run();
  return NextResponse.json({ ok: true });
});
