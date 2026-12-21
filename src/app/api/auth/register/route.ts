import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { clientIp, jsonError } from "@/lib/api";
import { getRegisterThrottle } from "@/lib/auth-lock";
import { authApi } from "@/lib/db/auth";
import { getDb, getSqlite } from "@/lib/db/client";
import { inviteCodes } from "@/lib/db/schema";
import { user } from "@/lib/db/auth-schema";
import { getConfig } from "@/lib/config";

const bodySchema = z.object({
  username: z
    .string()
    .trim()
    .min(2)
    .max(32)
    .regex(/^[a-zA-Z0-9_-]+$/, "用户名仅限字母数字与 - _"),
  password: z.string().min(8).max(256),
  name: z.string().min(1).max(40).default(""),
  inviteCode: z.string().max(40).optional(),
});

/**
 * 开放注册（design.md §2/§9 定论）：默认关闭；开启时可要求邀请码。
 * 邀请码在建号前原子预占一次使用数（失败自动回退），杜绝并发刷单次邀请码；
 * 注册成功后由前端立即登录（本路由不下发会话）。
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
  const { username: rawUsername, password, name, inviteCode } = parsed.data;
  const displayUsername = rawUsername.trim();
  const normalized = displayUsername.toLowerCase();

  if (!getConfig<boolean>("open_registration", false)) {
    return jsonError("REGISTRATION_CLOSED", "本站未开放注册，账号由管理员创建", 403);
  }

  const regThrottle = getRegisterThrottle();
  const ipKey = `reg:${clientIp(req)}`;
  const gate = regThrottle.check(ipKey);
  if (!gate.allowed) {
    return jsonError("TOO_MANY_ATTEMPTS", "注册尝试过于频繁，请稍后再试", 429, {
      retryAfterSec: gate.retryAfterSec,
    });
  }
  regThrottle.recordAttempt(ipKey);

  const db = getDb();
  const sqlite = getSqlite();
  let reservedInviteCode: string | null = null;
  if (getConfig<boolean>("invite_code_required", false)) {
    if (!inviteCode) return jsonError("INVITE_REQUIRED", "需要邀请码", 403);
    const code = inviteCode.trim().toUpperCase();
    const now = Date.now();
    const upd = sqlite
      .prepare(
        `UPDATE invite_codes
            SET uses = uses + 1
          WHERE code = ?
            AND disabled = 0
            AND (expires_at IS NULL OR expires_at > ?)
            AND uses < max_uses`,
      )
      .run(code, now);
    if (upd.changes !== 1) {
      const inv = db.select().from(inviteCodes).where(eq(inviteCodes.code, code)).all()[0];
      if (
        inv &&
        !inv.disabled &&
        (inv.expiresAt === null || inv.expiresAt > now) &&
        inv.uses >= inv.maxUses
      ) {
        return jsonError("INVITE_EXHAUSTED", "邀请码已达使用上限", 403);
      }
      return jsonError("INVITE_INVALID", "邀请码无效或已过期", 403);
    }
    reservedInviteCode = code;
  }

  const rollbackInvite = () => {
    if (!reservedInviteCode) return;
    sqlite
      .prepare("UPDATE invite_codes SET uses = MAX(0, uses - 1) WHERE code = ?")
      .run(reservedInviteCode);
    reservedInviteCode = null;
  };

  try {
    const res = await authApi.signUpEmail({
      body: {
        username: normalized,
        password,
        name: name || displayUsername,
        email: `${normalized}@users.mingdrama.local`,
      },
      headers: req.headers,
    });
    if (!res?.user) {
      rollbackInvite();
      return jsonError("REGISTER_FAILED", "注册失败", 500);
    }
    db.update(user)
      .set({ username: normalized, displayUsername })
      .where(eq(user.id, res.user.id))
      .run();
    return NextResponse.json({
      user: { id: res.user.id, username: normalized, displayUsername, name: res.user.name },
    });
  } catch (e) {
    rollbackInvite();
    const msg = e instanceof Error ? e.message : "注册失败";
    if (/already|unique/i.test(msg)) return jsonError("USER_EXISTS", "用户名已存在", 409);
    return jsonError("REGISTER_FAILED", msg, 500);
  }
}
