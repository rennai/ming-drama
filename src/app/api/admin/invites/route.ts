import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { jsonError, withAuth } from "@/lib/api";
import { getDb } from "@/lib/db/client";
import { inviteCodes } from "@/lib/db/schema";

/**
 * 邀请码管理（design.md §9 待决策 1 的定论：开放注册开启时可要求邀请码；
 * 单码限用 N 次（默认 1）、默认 7 天有效，超管可停用）。
 */
export const GET = withAuth(
  async () => {
    const rows = getDb()
      .select()
      .from(inviteCodes)
      .orderBy(desc(inviteCodes.createdAt))
      .all();
    return NextResponse.json({ items: rows });
  },
  { admin: true },
);

const bodySchema = z.object({
  maxUses: z.coerce.number().int().min(1).max(100).default(1),
  days: z.coerce.number().int().min(1).max(365).default(7),
});

export const POST = withAuth(
  async ({ req, session }) => {
    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return jsonError("BAD_JSON", "请求体不是合法 JSON", 400);
    }
    const parsed = bodySchema.safeParse(raw ?? {});
    if (!parsed.success) return jsonError("INVALID_PARAMS", "参数不合法（次数 1–100，天数 1–365）", 400);
    const code = randomBytes(5).toString("hex").toUpperCase();
    const now = Date.now();
    const expiresAt = now + parsed.data.days * 86400_000;
    getDb()
      .insert(inviteCodes)
      .values({
        code,
        createdBy: session.user.id,
        maxUses: parsed.data.maxUses,
        expiresAt,
        createdAt: now,
      })
      .run();
    return NextResponse.json({ code, maxUses: parsed.data.maxUses, expiresAt });
  },
  { admin: true },
);

/** 停用邀请码（支持 query ?code= 或 JSON body { code }） */
export const PATCH = withAuth(
  async ({ req }) => {
    let code = (req.nextUrl.searchParams.get("code") ?? "").trim().toUpperCase();
    if (!code) {
      try {
        const raw = (await req.json()) as { code?: unknown };
        if (typeof raw?.code === "string") code = raw.code.trim().toUpperCase();
      } catch {
        /* 无 body */
      }
    }
    if (!code) return jsonError("INVALID_PARAMS", "缺少 code", 400);
    const found = getDb().select().from(inviteCodes).where(eq(inviteCodes.code, code)).all();
    if (!found.length) return jsonError("NOT_FOUND", "邀请码不存在", 404);
    getDb().update(inviteCodes).set({ disabled: true }).where(eq(inviteCodes.code, code)).run();
    return NextResponse.json({ ok: true });
  },
  { admin: true },
);
