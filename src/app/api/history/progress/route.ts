import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, withAuth } from "@/lib/api";
import { getDb } from "@/lib/db/client";
import { watchHistory } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";

const bodySchema = z.object({
  seriesId: z.string().min(1),
  source: z.string().default("hongguo"),
  title: z.string().default(""),
  cover: z.string().default(""),
  ep: z.coerce.number().int().min(1),
  totalEps: z.coerce.number().int().min(0).default(0),
  updatedEps: z.coerce.number().int().min(0).default(0),
  positionSec: z.coerce.number().min(0).default(0),
  durationSec: z.coerce.number().min(0).default(0),
  done: z.boolean().optional(),
});

/**
 * 观看进度上报（播放页/续播调用）：按剧 upsert 一条记录；
 * 一击续播进入后清红点（design.md §5.7）。数据按用户隔离。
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
  const b = parsed.data;
  const now = Date.now();
  const db = getDb();

  const done =
    b.done ?? (b.totalEps > 0 && b.ep >= b.totalEps && b.positionSec >= b.durationSec - 5);
  const existing = db
    .select()
    .from(watchHistory)
    .where(
      and(
        eq(watchHistory.userId, session.user.id),
        eq(watchHistory.seriesId, b.seriesId),
        eq(watchHistory.source, b.source),
      ),
    )
    .all();

  if (existing.length) {
    const prev = existing[0]!;
    db.update(watchHistory)
      .set({
        title: b.title || prev.title,
        cover: b.cover || prev.cover,
        lastEp: b.ep,
        totalEps: b.totalEps || prev.totalEps,
        updatedEps: Math.max(b.updatedEps || 0, prev.updatedEps),
        positionSec: Math.round(b.positionSec),
        durationSec: Math.round(b.durationSec),
        done,
        // 进入播放并上报进度即视为已查看更新，清除该剧红点（design.md §5.7 一击续播并清红点）
        redDots: 0,
        updatedAt: now,
      })
      .where(eq(watchHistory.id, prev.id))
      .run();
    return NextResponse.json({ ok: true, id: prev.id });
  }
  const res = db
    .insert(watchHistory)
    .values({
      userId: session.user.id,
      seriesId: b.seriesId,
      source: b.source,
      title: b.title,
      cover: b.cover,
      totalEps: b.totalEps,
      updatedEps: b.updatedEps,
      lastEp: b.ep,
      positionSec: Math.round(b.positionSec),
      durationSec: Math.round(b.durationSec),
      done,
      redDots: 0,
      updatedAt: now,
      createdAt: now,
    })
    .run();
  return NextResponse.json({ ok: true, id: Number(res.lastInsertRowid) });
});
