import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { and, eq, gt } from "drizzle-orm";
import { jsonError } from "@/lib/api";
import { authApi } from "@/lib/db/auth";
import { getDb } from "@/lib/db/client";
import { inviteCodes } from "@/lib/db/schema";
import { user } from "@/lib/db/auth-schema";
import { getConfig } from "@/lib/config";

const bodySchema = z.object({
  username: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[a-zA-Z0-9_-]+$/, "用户名仅限字母数字与 - _"),
  password: z.string().min(8).max(256),
  name: z.string().min(1).max(40).default(""),
  inviteCode: z.string().max(40).optional(),
});

/**
 * 开放注册（design.md §2/§9 定论）：默认关闭；开启时可要求邀请码。
 * 邀请码校验通过后核销一次使用数；注册成功后由前端立即登录（本路由不下发会话）。
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return jsonError("BAD_JSON", "请求体不是合法 JSON", 400);
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return jsonError("INVALID_PARAMS", "参数不合法", 400);
  const { username, password, name, inviteCode } = parsed.data;

  if (!getConfig<boolean>("open_registration", false)) {
    return jsonError("REGISTRATION_CLOSED", "本站未开放注册，账号由管理员创建", 403);
  }
  const db = getDb();
  let matchedInviteId: number | null = null;
  if (getConfig<boolean>("invite_code_required", false)) {
    if (!inviteCode) return jsonError("INVITE_REQUIRED", "需要邀请码", 403);
    const rows = await db
      .select()
      .from(inviteCodes)
      .where(
        and(
          eq(inviteCodes.code, inviteCode.trim().toUpperCase()),
          eq(inviteCodes.disabled, false),
          gt(inviteCodes.expiresAt, Date.now()),
        ),
      );
    const inv = rows[0];
    if (!inv) return jsonError("INVITE_INVALID", "邀请码无效或已过期", 403);
    if (inv.uses >= inv.maxUses) return jsonError("INVITE_EXHAUSTED", "邀请码已达使用上限", 403);
    matchedInviteId = inv.id;
  }
  try {
    const res = await authApi.signUpEmail({
      body: {
        username,
        password,
        name: name || username,
        email: `${username}@users.mingdrama.local`,
      },
      headers: req.headers,
    });
    if (!res?.user) return jsonError("REGISTER_FAILED", "注册失败", 500);
    await db.update(user).set({ username }).where(eq(user.id, res.user.id)).run();
    // 建号成功后再核销邀请码，防止用户名已存在等失败误烧一次性邀请码
    if (matchedInviteId !== null) {
      const cur = db.select().from(inviteCodes).where(eq(inviteCodes.id, matchedInviteId)).all()[0];
      if (cur) {
        db.update(inviteCodes).set({ uses: cur.uses + 1 }).where(eq(inviteCodes.id, cur.id)).run();
      }
    }
    return NextResponse.json({ user: { id: res.user.id, username, name: res.user.name } });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "注册失败";
    if (/already|unique/i.test(msg)) return jsonError("USER_EXISTS", "用户名已存在", 409);
    return jsonError("REGISTER_FAILED", msg, 500);
  }
}
