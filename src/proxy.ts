import { NextRequest, NextResponse } from "next/server";

/**
 * 强制登录中间件（design.md §1 硬约束 1）。
 *  - 未登录访问页面路由 → 302 到 /login
 *  - 未登录访问 /api/* → 401 JSON（登录页、认证接口、健康检查、应用清单与静态资源放行）
 * 说明：这里只做 cookie 存在性快速判断（Edge runtime 不能碰 SQLite）；
 *       会话真伪与有效期由各 API 内 authApi.getSession 校验，伪造/过期 cookie 最终拿到 401。
 */

/** 允许未登录访问的精确路径 */
const PUBLIC_EXACT = new Set<string>([
  "/login",
  "/api/health",
  "/manifest.webmanifest",
  "/apple-touch-icon.png",
]);

/**
 * 允许未登录访问的前缀。
 * /software/ 是软解库与解码器（公开的开源库，和应用的脚本、样式同类）：它们走登录拦截的话，
 * 没登录态时浏览器拿到的是一个带永久缓存头的重定向（next.config.ts 给带指纹的地址加了 immutable），
 * 会把「跳去登录页」一直记住，软解从此失败
 */
const PUBLIC_PREFIXES = ["/api/auth/", "/icons/", "/software/"];

function isPublic(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  return PUBLIC_PREFIXES.some((p) => pathname.startsWith(p));
}

/** Better Auth 会话 cookie（advanced.cookiePrefix = mingdrama） */
function hasSessionCookie(req: NextRequest): boolean {
  const all = req.cookies.getAll();
  return all.some((c) => c.name.startsWith("mingdrama.session_token"));
}

export default function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (isPublic(pathname)) return NextResponse.next();
  if (hasSessionCookie(req)) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      { error: "UNAUTHORIZED", message: "未登录" },
      { status: 401 },
    );
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = pathname === "/" ? "" : `?from=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // 跳过静态资源与应用图标；清单文件在代码内放行（便于测试枚举）
  matcher: [
    "/((?!_next/static|_next/image|favicon\\.ico|\\.png$|\\.svg$|\\.jpg$|\\.jpeg$|\\.webp$|\\.ico$).*)",
  ],
};
