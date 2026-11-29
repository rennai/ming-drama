import { NextRequest, NextResponse } from "next/server";
import { ZodType } from "zod";
import { authApi } from "./db/auth";

/**
 * API 通用辅助：JSON 响应、入参校验、会话与角色包装。
 */

export function json(data: unknown, status = 200, headers?: HeadersInit): NextResponse {
  return NextResponse.json(data, { status, headers });
}

export function jsonError(
  code: string,
  message: string,
  status = 400,
  extra?: Record<string, unknown>,
): NextResponse {
  return NextResponse.json({ error: code, message, ...extra }, { status });
}

export async function parseBody<T>(
  req: NextRequest,
  schema: ZodType<T>,
): Promise<{ ok: true; data: T } | { ok: false; res: NextResponse }> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return { ok: false, res: jsonError("BAD_JSON", "请求体不是合法 JSON", 400) };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      res: jsonError("INVALID_PARAMS", parsed.error.issues[0]?.message ?? "参数不合法", 400),
    };
  }
  return { ok: true, data: parsed.data };
}

export function clientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim();
  return req.headers.get("x-real-ip") ?? "127.0.0.1";
}

export interface AuthedContext<P> {
  req: NextRequest;
  params: P;
  session: {
    user: {
      id: string;
      name: string;
      username: string | null;
      role: string | null;
      banned: boolean;
    };
    session: { id: string; userId: string; expiresAt: Date };
  };
}

export interface WithAuthOptions {
  /** 仅超级管理员可访问（design.md §2 角色拦截） */
  admin?: boolean;
}

type AuthedHandler<P> = (ctx: AuthedContext<P>) => Promise<NextResponse> | NextResponse;

type RouteHandler<P> = (
  req: NextRequest,
  ctx: { params: Promise<P> },
) => Promise<NextResponse> | NextResponse;

/**
 * 会话包装：强制登录（硬约束 1）、可选角色拦截、禁用用户立即失效。
 */
export function withAuth<P extends Record<string, string> = Record<string, string>>(
  handler: AuthedHandler<P>,
  opts: WithAuthOptions = {},
): RouteHandler<P> {
  return async (req: NextRequest, ctx?: { params: Promise<P> }) => {
    const result = await authApi.getSession({ headers: req.headers });
    if (!result?.user) {
      return jsonError("UNAUTHORIZED", "未登录或会话已过期", 401);
    }
    // 禁用（ban）用户现有会话立即失效：每次请求校验 banned 标记
    if (result.user.banned) {
      return jsonError("FORBIDDEN", "账号已被禁用", 403);
    }
    if (opts.admin && result.user.role !== "admin") {
      return jsonError("FORBIDDEN", "需要超级管理员权限", 403);
    }
    const params = ctx?.params ? await ctx.params : ({} as P);
    return handler({
      req,
      params,
      session: {
        user: {
          id: result.user.id,
          name: result.user.name,
          username: result.user.username ?? null,
          role: result.user.role ?? null,
          banned: Boolean(result.user.banned),
        },
        session: {
          id: result.session.id,
          userId: result.session.userId,
          expiresAt: result.session.expiresAt,
        },
      },
    });
  };
}

/** 未登录枚举测试与页面调用共用：401 统一形状 */
export const unauthorized = (): NextResponse =>
  jsonError("UNAUTHORIZED", "未登录或会话已过期", 401);
