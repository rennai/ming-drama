import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { jsonError, withAuth } from "@/lib/api";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db/client";
import { playerPrefs } from "@/lib/db/schema";

const prefsSchema = z.object({
  theme: z.enum(["system", "light", "dark"]).optional(),
  uiScale: z.enum(["normal", "large"]).optional(),
  defaultQuality: z.enum(["auto", "1080P", "720P"]).optional(),
  speedStep: z.coerce
    .number()
    .refine((v) => v === 0.25 || v === 0.5 || v === 1, "倍速步长仅支持 0.25 / 0.5 / 1")
    .optional(),
  shortcuts: z.record(z.string(), z.string()).optional(),
  downloadTemplate: z.string().max(200).optional(),
  notifyNewEp: z.boolean().optional(),
  checkUpdateScope: z.enum(["all", "top-season", "unfinished", "exclude-low"]).optional(),
  volume: z.number().min(0).max(1).optional(),
  muted: z.boolean().optional(),
});

/** 个人设置：读取（无则默认值）/合并写入（design.md §5.10，按用户隔离） */
export const GET = withAuth(async ({ session }) => {
  const row = getDb()
    .select()
    .from(playerPrefs)
    .where(eq(playerPrefs.userId, session.user.id))
    .all();
  const prefs = row.length ? (JSON.parse(row[0]!.prefs) as Record<string, unknown>) : {};
  const sysDefaultQuality = getConfig<string>("default_quality", "auto");
  return NextResponse.json({
    prefs: {
      theme: "system",
      uiScale: "normal",
      defaultQuality: sysDefaultQuality,
      speedStep: 0.5,
      downloadTemplate: "{剧名}/第{集}集-{标题}",
      notifyNewEp: true,
      ...prefs,
    },
  });
});

export const PUT = withAuth(async ({ req, session }) => {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return jsonError("BAD_JSON", "请求体不是合法 JSON", 400);
  }
  const parsed = prefsSchema.safeParse(raw);
  if (!parsed.success) return jsonError("INVALID_PARAMS", "参数不合法", 400);
  const db = getDb();
  const row = db
    .select()
    .from(playerPrefs)
    .where(eq(playerPrefs.userId, session.user.id))
    .all();
  const current = row.length
    ? (JSON.parse(row[0]!.prefs) as Record<string, unknown>)
    : {};
  const next = { ...current, ...cleanUndefined(parsed.data) };
  const now = Date.now();
  db.insert(playerPrefs)
    .values({ userId: session.user.id, prefs: JSON.stringify(next), updatedAt: now })
    .onConflictDoUpdate({
      target: playerPrefs.userId,
      set: { prefs: JSON.stringify(next), updatedAt: now },
    })
    .run();
  return NextResponse.json({ ok: true, prefs: next });
});

function cleanUndefined(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out;
}
