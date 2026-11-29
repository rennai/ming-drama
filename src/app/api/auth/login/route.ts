import { z } from "zod";
import { NextRequest, NextResponse } from "next/server";
import { authApi } from "@/lib/db/auth";
import { clientIp, json, jsonError, parseBody } from "@/lib/api";
import { getLoginThrottle } from "@/lib/auth-lock";
import { bootstrapOnce } from "@/lib/bootstrap";

/**
 * 登录（用户名 + 密码）。
 *  - 登录失败限速与短期锁定（src/lib/auth-lock.ts）
 *  - 会话 cookie 由 Better Auth 签发（argon2 校验在其内部）
 */

const bodySchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(256),
});

export async function POST(req: NextRequest): Promise<NextResponse> {
  await bootstrapOnce();
  const parsed = await parseBody(req, bodySchema);
  if (!parsed.ok) return parsed.res;
  const { username, password } = parsed.data;

  const throttle = getLoginThrottle();
  const key = `${clientIp(req)}|${username.toLowerCase()}`;
  const gate = throttle.check(key);
  if (!gate.allowed) {
    return jsonError(
      gate.reason === "locked" ? "LOCKED" : "TOO_MANY_ATTEMPTS",
      gate.reason === "locked"
        ? `失败次数过多，账号已临时锁定，请 ${gate.retryAfterSec} 秒后再试`
        : "尝试过于频繁，请稍后再试",
      429,
      { retryAfterSec: gate.retryAfterSec },
    );
  }
  throttle.recordAttempt(key);

  try {
    const res = await authApi.signInUsername({
      body: { username, password },
      headers: req.headers,
      asResponse: true,
    });
    if (!res.ok) {
      throttle.recordFailure(key);
      return jsonError("INVALID_CREDENTIALS", "用户名或密码不正确", 401);
    }
    // 禁用账号：Better Auth 会拒绝登录（banned user），落到 !res.ok 分支；
    // 这里再兜底解析一次用户信息
    const body = (await res.json()) as {
      user?: { id: string; name: string; username: string | null; role: string | null };
    };
    throttle.recordSuccess(key);
    const out = json({
      user: {
        id: body.user?.id,
        name: body.user?.name,
        username: body.user?.username,
        role: body.user?.role ?? "user",
      },
    });
    for (const c of res.headers.getSetCookie()) out.headers.append("set-cookie", c);
    return out;
  } catch {
    // Better Auth 抛错 = 凭据无效/账号禁用
    throttle.recordFailure(key);
    const after = throttle.check(key);
    return jsonError("INVALID_CREDENTIALS", "用户名或密码不正确", 401, {
      locked: after.reason === "locked",
      retryAfterSec: after.retryAfterSec,
    });
  }
}
