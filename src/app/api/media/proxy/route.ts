import { NextResponse } from "next/server";
import { jsonError, withAuth } from "@/lib/api";
import { verifyTicket } from "@/lib/media-ticket";
import { assertPublicHttpUrl } from "@/lib/media-guard";
import { getConfig } from "@/lib/config";
import { isFixedMode } from "@/lib/source";

/**
 * 媒体字节兜底代理——全站唯一允许转发上游媒体字节的接口（migration.md §14 要点 5）。
 * 仅当某 CDN 域名实测要求 Referer（默认清单为空）时对该域名放行：
 *  1. 必须携带有效票据（HMAC 绑定当前登录用户 + 完整 URL + 过期时间）；
 *  2. 媒体地址必须通过公网校验（SSRF 防护）；
 *  3. 域名必须在系统配置 proxy_domains 白名单内；
 *  4. 支持 Range 透传（下载进度依赖 Content-Range）。
 */
export const GET = withAuth(async ({ req, session }) => {
  const sp = req.nextUrl.searchParams;
  const ticket = sp.get("ticket") ?? "";
  const url = sp.get("url") ?? "";
  if (!ticket || !url) return jsonError("INVALID_PARAMS", "缺少 ticket 或 url", 400);

  const v = verifyTicket(ticket, { userId: session.user.id, url });
  if (!v.ok) {
    return jsonError("TICKET_REJECTED", `票据校验失败：${v.reason}`, 403);
  }
  // 固定数据模式指向本地相对路径，跳过公网校验；真实模式必须过校验
  if (!isFixedMode()) {
    const guard = await assertPublicHttpUrl(url);
    if (!guard.ok) {
      return jsonError("URL_REJECTED", `媒体地址校验未通过：${guard.reason}`, 403);
    }
  }
  const allowDomains = getConfig<string[]>("proxy_domains", []);
  let host: string;
  try {
    host = new URL(url).host;
  } catch {
    // 固定数据模式的本地相对路径：视为未登记域名 → 走 PROXY_NOT_ALLOWED（404）
    if (isFixedMode()) {
      host = "test-media.local";
    } else {
      return jsonError("URL_REJECTED", "URL 无法解析", 403);
    }
  }
  if (!allowDomains.includes(host)) {
    // 默认零转发：未登记需要兜底的域名一律直连，不经服务器
    return jsonError("PROXY_NOT_ALLOWED", "该域名未登记需要服务器兜底，应直连 CDN", 404);
  }
  const range = req.headers.get("range") ?? undefined;
  const upstream = await fetch(url, {
    headers: range ? { Range: range } : {},
    redirect: "follow",
  });
  if (!upstream.ok && upstream.status !== 206) {
    return jsonError("UPSTREAM_FAILED", `上游返回 ${upstream.status}`, 502);
  }
  const headers = new Headers();
  for (const h of ["content-type", "content-length", "accept-ranges", "content-range", "etag"]) {
    const val = upstream.headers.get(h);
    if (val) headers.set(h, val);
  }
  headers.set("cache-control", "no-store");
  return new NextResponse(upstream.body, { status: upstream.status, headers });
});
