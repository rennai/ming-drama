import { NextResponse } from "next/server";
import { jsonError, withAuth } from "@/lib/api";
import { verifyTicket } from "@/lib/media-ticket";
import { assertPublicHttpUrl } from "@/lib/media-guard";
import { safePublicFetch } from "@/lib/safe-fetch";
import { getConfig } from "@/lib/config";
import { isFixedMode } from "@/lib/source";

let activeProxyStreams = 0;
const MAX_ACTIVE_PROXY_STREAMS = 2;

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
  if (activeProxyStreams >= MAX_ACTIVE_PROXY_STREAMS) {
    return jsonError("PROXY_BUSY", "代理通道繁忙，请稍后重试", 503);
  }
  activeProxyStreams += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeProxyStreams = Math.max(0, activeProxyStreams - 1);
  };

  let upstream: Response;
  try {
    const range = req.headers.get("range") ?? undefined;
    upstream = await safePublicFetch(url, {
      headers: range ? { Range: range } : {},
      signal: req.signal,
      maxRedirects: 5,
      skipGuard: isFixedMode(),
    });
  } catch (e) {
    release();
    const msg = e instanceof Error ? e.message : "代理请求失败";
    if (msg.startsWith("WEB_ADDRESS_REJECTED")) {
      return jsonError("URL_REJECTED", msg, 403);
    }
    return jsonError("UPSTREAM_FAILED", msg, 502);
  }

  if (!upstream.ok && upstream.status !== 206) {
    await upstream.body?.cancel().catch(() => {});
    release();
    return jsonError("UPSTREAM_FAILED", `上游返回 ${upstream.status}`, 502);
  }
  const headers = new Headers();
  for (const h of ["content-type", "content-length", "accept-ranges", "content-range", "etag"]) {
    const val = upstream.headers.get(h);
    if (val) headers.set(h, val);
  }
  headers.set("cache-control", "no-store");
  if (!upstream.body) {
    release();
    return new NextResponse(null, { status: upstream.status, headers });
  }
  const reader = upstream.body.getReader();
  const bodyStream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          release();
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        release();
        controller.error(err);
      }
    },
    async cancel(reason) {
      release();
      await reader.cancel(reason).catch(() => {});
    },
  });
  return new NextResponse(bodyStream, { status: upstream.status, headers });
});
