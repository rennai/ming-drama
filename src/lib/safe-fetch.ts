import { assertPublicHttpUrl } from "@/lib/media-guard";
import { upstreamFetch } from "@/lib/upstream-proxy";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_MAX_REDIRECTS = 5;

export interface SafeFetchInit extends RequestInit {
  maxRedirects?: number;
  /** 固定数据模式（本地相对路径）可跳过首跳公网校验 */
  skipGuard?: boolean;
  /** 是否走 MINGDRAMA_UPSTREAM_PROXY */
  viaUpstreamProxy?: boolean;
}

/**
 * 带逐跳 SSRF 校验的公网 fetch：
 * 固定使用 `redirect: "manual"`，首跳与每次 3xx 跳转目标均经 `assertPublicHttpUrl` 校验。
 */
export async function safePublicFetch(url: string | URL, init: SafeFetchInit = {}): Promise<Response> {
  const {
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    skipGuard = false,
    viaUpstreamProxy = false,
    ...rest
  } = init;
  const doFetch = viaUpstreamProxy ? upstreamFetch : fetch;

  let current = typeof url === "string" ? url : url.href;
  let method = (rest.method ?? "GET").toUpperCase();
  let body = rest.body;

  for (let hop = 0; ; hop++) {
    if (!(hop === 0 && skipGuard)) {
      const guard = await assertPublicHttpUrl(current);
      if (!guard.ok) throw new Error(`WEB_ADDRESS_REJECTED: ${guard.reason}`);
    }
    const res = await doFetch(current, {
      ...rest,
      method,
      body,
      redirect: "manual",
    });
    if (!REDIRECT_STATUSES.has(res.status)) return res;

    const location = res.headers.get("location");
    await res.body?.cancel().catch(() => {});
    if (!location) return res;
    if (hop >= maxRedirects) throw new Error("WEB_TOO_MANY_REDIRECTS");

    let base: URL;
    try {
      base = new URL(current);
    } catch {
      throw new Error("WEB_ADDRESS_REJECTED: URL 无法解析");
    }
    current = new URL(location, base).href;
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
      method = "GET";
      body = undefined;
    }
  }
}

/** 流式读取响应体并严格限制字节上限，超限立即取消流读入 */
export async function readResponseBytesWithLimit(
  res: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error("WEB_RESPONSE_TOO_LARGE");
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error("WEB_RESPONSE_TOO_LARGE");
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let received = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("WEB_RESPONSE_TOO_LARGE");
      }
      chunks.push(Buffer.from(value));
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  }
  return Buffer.concat(chunks, received);
}
