import { z } from "zod";
import { NextRequest, NextResponse } from "next/server";
import { authApi } from "@/lib/db/auth";
import { clientIp, json, jsonError, parseBody } from "@/lib/api";
import { getIpLoginThrottle, getLoginThrottle } from "@/lib/auth-lock";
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
  const normalizedUsername = username.trim().toLowerCase();

  const userThrottle = getLoginThrottle();
  const ipThrottle = getIpLoginThrottle();
  const ipKey = `ip:${clientIp(req)}`;
  const userKey = `user:${normalizedUsername}`;

  const userGate = userThrottle.check(userKey);
  if (!userGate.allowed) {
    return jsonError(
      userGate.reason === "locked" ? "LOCKED" : "TOO_MANY_ATTEMPTS",
      userGate.reason === "locked"
        ? `失败次数过多，账号已临时锁定，请 ${userGate.retryAfterSec} 秒后再试`
        : "尝试过于频繁，请稍后再试",
      429,
      { retryAfterSec: userGate.retryAfterSec },
    );
  }
  const ipGate = ipThrottle.check(ipKey);
  if (!ipGate.allowed) {
    return jsonError("TOO_MANY_ATTEMPTS", "尝试过于频繁，请稍后再试", 429, {
      retryAfterSec: ipGate.retryAfterSec,
    });
  }
  ipThrottle.recordAttempt(ipKey);
  userThrottle.recordAttempt(userKey);

  try {
    const res = await authApi.signInUsername({
      body: { username: normalizedUsername, password },
      headers: req.headers,
      asResponse: true,
    });
    if (!res.ok) {
      userThrottle.recordFailure(userKey);
      return jsonError("INVALID_CREDENTIALS", "用户名或密码不正确", 401);
    }
    // 禁用账号：Better Auth 会拒绝登录（banned user），落到 !res.ok 分支；
    // 这里再兜底解析一次用户信息
    const body = (await res.json()) as {
      user?: { id: string; name: string; username: string | null; role: string | null };
    };
    userThrottle.recordSuccess(userKey);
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
    userThrottle.recordFailure(userKey);
    const after = userThrottle.check(userKey);
    return jsonError("INVALID_CREDENTIALS", "用户名或密码不正确", 401, {
      locked: after.reason === "locked",
      retryAfterSec: after.retryAfterSec,
    });
  }
}
