/**
 * 可选上游代理出站通道（HTTP / HTTPS CONNECT 与 SOCKS5 / SOCKS5h）。
 * 由环境变量 MINGDRAMA_UPSTREAM_PROXY 显式启用；未配置时原样走原生 fetch。
 */
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { brotliDecompressSync, gunzipSync, inflateRawSync, inflateSync } from "node:zlib";
import { assertPublicHttpUrl } from "@/lib/media-guard";

export interface ParsedProxy {
  protocol: "http:" | "https:" | "socks5:" | "socks5h:";
  host: string;
  port: number;
  username: string;
  password: string;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;
const DEFAULT_MAX_BODY_BYTES = 16 * 1024 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function getUpstreamProxy(): string | null {
  const raw = process.env.MINGDRAMA_UPSTREAM_PROXY?.trim();
  return raw ? raw : null;
}

export function parseProxyUrl(raw: string): ParsedProxy {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("UPSTREAM_PROXY_INVALID");
  }
  const proto = url.protocol.toLowerCase();
  if (proto !== "http:" && proto !== "https:" && proto !== "socks5:" && proto !== "socks5h:") {
    throw new Error("UPSTREAM_PROXY_UNSUPPORTED");
  }
  const defaultPort = proto === "https:" ? 443 : proto === "http:" ? 80 : 1080;
  const port = url.port ? Number(url.port) : defaultPort;
  if (!url.hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("UPSTREAM_PROXY_INVALID");
  }
  return {
    protocol: proto,
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port,
    username: url.username ? decodeURIComponent(url.username) : "",
    password: url.password ? decodeURIComponent(url.password) : "",
  };
}

class SocketReader {
  private buffer = Buffer.alloc(0);
  private waiters: Array<() => void> = [];
  private closedError: Error | null = null;

  private readonly onData = (chunk: Buffer) => {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this.flushWaiters();
  };
  private readonly onError = (err: Error) => {
    this.closedError = err;
    this.flushWaiters();
  };
  private readonly onClose = () => {
    this.closedError ??= new Error("UPSTREAM_PROXY_CLOSED");
    this.flushWaiters();
  };

  constructor(private readonly socket: net.Socket) {
    socket.on("data", this.onData);
    socket.on("error", this.onError);
    socket.on("close", this.onClose);
  }

  private flushWaiters(): void {
    const list = this.waiters.splice(0);
    for (const wake of list) wake();
  }

  private waitForMore(): Promise<void> {
    if (this.closedError) return Promise.reject(this.closedError);
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }

  async readExact(n: number): Promise<Buffer> {
    while (this.buffer.length < n) {
      await this.waitForMore();
    }
    const out = this.buffer.subarray(0, n);
    this.buffer = this.buffer.subarray(n);
    return out;
  }

  async readUntilHeaderEnd(maxBytes = 16 * 1024): Promise<Buffer> {
    for (;;) {
      const idx = this.buffer.indexOf("\r\n\r\n");
      if (idx >= 0) {
        const end = idx + 4;
        const out = this.buffer.subarray(0, end);
        this.buffer = this.buffer.subarray(end);
        return out;
      }
      if (this.buffer.length > maxBytes) throw new Error("UPSTREAM_PROXY_HEADER_TOO_LARGE");
      await this.waitForMore();
    }
  }

  detach(): void {
    this.socket.off("data", this.onData);
    this.socket.off("error", this.onError);
    this.socket.off("close", this.onClose);
    if (this.buffer.length > 0) {
      const rest = this.buffer;
      this.buffer = Buffer.alloc(0);
      this.socket.unshift(rest);
    }
  }
}

function connectRawProxySocket(proxy: ParsedProxy, timeoutMs: number, signal?: AbortSignal): Promise<net.Socket> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => finish(new DOMException("Aborted", "AbortError") as unknown as Error, socket);
    const finish = (err?: Error, sock?: net.Socket) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (err) {
        sock?.destroy();
        reject(err);
      } else if (sock) {
        resolve(sock);
      }
    };
    const socket: net.Socket =
      proxy.protocol === "https:"
        ? tls.connect({ host: proxy.host, port: proxy.port, servername: proxy.host, rejectUnauthorized: true }, () =>
            finish(undefined, socket),
          )
        : net.connect({ host: proxy.host, port: proxy.port }, () => finish(undefined, socket));
    const timer = setTimeout(() => finish(new Error("UPSTREAM_PROXY_TIMEOUT"), socket), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    socket.once("error", (err) => finish(err, socket));
  });
}

async function negotiateHttpConnect(
  socket: net.Socket,
  proxy: ParsedProxy,
  targetHost: string,
  targetPort: number,
): Promise<void> {
  const reader = new SocketReader(socket);
  try {
    const authority = targetHost.includes(":") ? `[${targetHost}]:${targetPort}` : `${targetHost}:${targetPort}`;
    const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`];
    if (proxy.username || proxy.password) {
      const token = Buffer.from(`${proxy.username}:${proxy.password}`, "utf8").toString("base64");
      lines.push(`Proxy-Authorization: Basic ${token}`);
    }
    lines.push("", "");
    socket.write(lines.join("\r\n"));
    const headerBuf = await reader.readUntilHeaderEnd();
    const statusLine = headerBuf.toString("latin1").split("\r\n", 1)[0] ?? "";
    if (!/^HTTP\/1\.[01]\s+200\b/i.test(statusLine)) {
      throw new Error(`UPSTREAM_PROXY_CONNECT_FAILED: ${statusLine}`);
    }
  } finally {
    reader.detach();
  }
}

async function negotiateSocks5(
  socket: net.Socket,
  proxy: ParsedProxy,
  targetHost: string,
  targetPort: number,
): Promise<void> {
  const reader = new SocketReader(socket);
  try {
    const hasAuth = Boolean(proxy.username || proxy.password);
    socket.write(Buffer.from(hasAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00]));
    const greeting = await reader.readExact(2);
    if (greeting[0] !== 0x05 || greeting[1] === 0xff) {
      throw new Error("UPSTREAM_SOCKS5_REJECTED");
    }
    if (greeting[1] === 0x02) {
      const u = Buffer.from(proxy.username, "utf8");
      const p = Buffer.from(proxy.password, "utf8");
      if (u.length > 255 || p.length > 255) throw new Error("UPSTREAM_SOCKS5_AUTH_TOO_LONG");
      socket.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
      const authReply = await reader.readExact(2);
      if (authReply[0] !== 0x01 || authReply[1] !== 0x00) {
        throw new Error("UPSTREAM_SOCKS5_AUTH_FAILED");
      }
    } else if (greeting[1] !== 0x00) {
      throw new Error("UPSTREAM_SOCKS5_UNSUPPORTED_METHOD");
    }

    const hostBuf = Buffer.from(targetHost, "utf8");
    if (hostBuf.length > 255) throw new Error("UPSTREAM_SOCKS5_HOST_TOO_LONG");
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort, 0);
    socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf]));

    const head = await reader.readExact(4);
    if (head[0] !== 0x05 || head[1] !== 0x00) {
      throw new Error(`UPSTREAM_SOCKS5_CONNECT_FAILED: ${head[1]}`);
    }
    const atyp = head[3];
    if (atyp === 0x01) {
      await reader.readExact(6);
    } else if (atyp === 0x03) {
      const len = (await reader.readExact(1))[0]!;
      await reader.readExact(len + 2);
    } else if (atyp === 0x04) {
      await reader.readExact(18);
    } else {
      throw new Error("UPSTREAM_SOCKS5_INVALID_ATYP");
    }
  } finally {
    reader.detach();
  }
}

export async function openProxySocket(
  proxyRaw: string,
  targetHost: string,
  targetPort: number,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<net.Socket> {
  const proxy = parseProxyUrl(proxyRaw);
  const deadline = Date.now() + timeoutMs;
  const socket = await connectRawProxySocket(proxy, timeoutMs, signal);
  let timer: NodeJS.Timeout | null = null;
  const onAbort = () => socket.destroy(new Error("Aborted"));
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const remaining = Math.max(100, deadline - Date.now());
    await Promise.race([
      proxy.protocol === "http:" || proxy.protocol === "https:"
        ? negotiateHttpConnect(socket, proxy, targetHost, targetPort)
        : negotiateSocks5(socket, proxy, targetHost, targetPort),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("UPSTREAM_PROXY_TIMEOUT")), remaining);
      }),
    ]);
    return socket;
  } catch (err) {
    socket.destroy();
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function upgradeTls(
  socket: net.Socket,
  servername: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<tls.TLSSocket> {
  if (signal?.aborted) {
    socket.destroy();
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      tlsSock.destroy();
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const tlsSock = tls.connect({ socket, servername, rejectUnauthorized: true }, () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(tlsSock);
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      tlsSock.destroy();
      reject(new Error("UPSTREAM_PROXY_TLS_TIMEOUT"));
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    tlsSock.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      tlsSock.destroy();
      reject(err);
    });
  });
}

function normalizeBody(body: BodyInit | null | undefined): Buffer | null {
  if (body === undefined || body === null) return null;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8");
  throw new Error("UPSTREAM_PROXY_UNSUPPORTED_BODY");
}

function decodeBody(
  raw: Buffer,
  encoding: string | string[] | undefined,
  maxBytes = DEFAULT_MAX_BODY_BYTES,
): Buffer {
  const kind = String(encoding ?? "").trim().toLowerCase();
  const options = { maxOutputLength: maxBytes };
  if (!kind || kind === "identity") return raw;
  if (kind === "gzip" || kind === "x-gzip") return gunzipSync(raw, options);
  if (kind === "deflate") {
    try {
      return inflateSync(raw, options);
    } catch {
      return inflateRawSync(raw, options);
    }
  }
  if (kind === "br") return brotliDecompressSync(raw, options);
  return raw;
}

async function sendOnceViaProxy(
  proxyRaw: string,
  target: URL,
  method: string,
  headersInit: HeadersInit | undefined,
  bodyBuf: Buffer | null,
  signal: AbortSignal | undefined,
  maxBytes = DEFAULT_MAX_BODY_BYTES,
): Promise<Response> {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }
  const proxy = parseProxyUrl(proxyRaw);
  const isHttpsTarget = target.protocol === "https:";
  const targetPort = target.port ? Number(target.port) : isHttpsTarget ? 443 : 80;

  let socket: net.Socket;
  let requestPath = `${target.pathname}${target.search}`;
  const outHeaders: Record<string, string> = {};
  new Headers(headersInit).forEach((value, key) => {
    outHeaders[key] = value;
  });

  if (!isHttpsTarget && (proxy.protocol === "http:" || proxy.protocol === "https:")) {
    // Plain HTTP target via HTTP/HTTPS proxy uses absolute-URI form
    socket = await connectRawProxySocket(proxy, DEFAULT_TIMEOUT_MS, signal);
    requestPath = target.href;
    outHeaders["host"] ??= target.host;
    if (proxy.username || proxy.password) {
      const token = Buffer.from(`${proxy.username}:${proxy.password}`, "utf8").toString("base64");
      outHeaders["proxy-authorization"] = `Basic ${token}`;
    }
  } else {
    const tunnel = await openProxySocket(proxyRaw, target.hostname, targetPort, DEFAULT_TIMEOUT_MS, signal);
    socket = isHttpsTarget ? await upgradeTls(tunnel, target.hostname, DEFAULT_TIMEOUT_MS, signal) : tunnel;
  }

  if (bodyBuf && !Object.keys(outHeaders).some((k) => k.toLowerCase() === "content-length")) {
    outHeaders["content-length"] = String(bodyBuf.length);
  }

  const singleAgent = isHttpsTarget
    ? new https.Agent({ keepAlive: false })
    : new http.Agent({ keepAlive: false });
  (singleAgent as unknown as { createConnection: () => net.Socket }).createConnection = () => socket;

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const req = (isHttpsTarget ? https.request : http.request)(
      {
        hostname: target.hostname,
        port: targetPort,
        path: requestPath,
        method,
        headers: outHeaders,
        agent: singleAgent,
      },
      (res) => {
        const declared = Number(res.headers["content-length"] ?? 0);
        if (Number.isFinite(declared) && declared > maxBytes) {
          settled = true;
          cleanup();
          const err = new Error("WEB_RESPONSE_TOO_LARGE");
          res.destroy(err);
          req.destroy(err);
          reject(err);
          return;
        }
        const chunks: Buffer[] = [];
        let received = 0;
        res.on("data", (c: Buffer) => {
          if (settled) return;
          received += c.byteLength;
          if (received > maxBytes) {
            settled = true;
            cleanup();
            const err = new Error("WEB_RESPONSE_TOO_LARGE");
            res.destroy(err);
            req.destroy(err);
            reject(err);
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => {
          if (settled) return;
          settled = true;
          cleanup();
          const status = res.statusCode ?? 200;
          const headers = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (v === undefined) continue;
            if (k.toLowerCase() === "set-cookie") {
              for (const item of Array.isArray(v) ? v : [v]) headers.append("set-cookie", item);
            } else {
              headers.set(k, Array.isArray(v) ? v.join(", ") : v);
            }
          }
          const raw = Buffer.concat(chunks, received);
          const encoding = res.headers["content-encoding"];
          let decoded: Buffer;
          try {
            decoded = raw.length ? decodeBody(raw, encoding, maxBytes) : raw;
          } catch {
            reject(new Error("WEB_RESPONSE_TOO_LARGE"));
            return;
          }
          if (encoding) {
            headers.delete("content-encoding");
            headers.delete("content-length");
          }
          const nullBody = status === 204 || status === 205 || status === 304;
          resolve(
            new Response(nullBody ? null : new Uint8Array(decoded), {
              status,
              statusText: res.statusMessage ?? "",
              headers,
            }),
          );
        });
        res.on("error", (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        });
      },
    );

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const reason = signal?.reason ?? new DOMException("Aborted", "AbortError");
      req.destroy(reason instanceof Error ? reason : new Error(String(reason)));
      reject(reason);
    };
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

/**
 * 若配置了 MINGDRAMA_UPSTREAM_PROXY，则通过 HTTP/HTTPS/SOCKS5 代理发出请求；
 * 未配置时直接调用原生 fetch（自动跟随跳转时对每跳执行公网校验，防 302 跳内网）。
 */
export async function upstreamFetch(url: string | URL, init: RequestInit = {}): Promise<Response> {
  const proxy = getUpstreamProxy();
  if (!proxy) {
    const redirectMode = init.redirect ?? "follow";
    if (redirectMode !== "follow") return fetch(url, init);
    let current = String(url);
    let method = (init.method ?? "GET").toUpperCase();
    let body = init.body;
    for (let hop = 0; ; hop++) {
      const res = await fetch(current, { ...init, method, body, redirect: "manual" });
      if (!REDIRECT_STATUSES.has(res.status)) return res;
      const loc = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!loc) return res;
      if (hop >= MAX_REDIRECTS) throw new Error("UPSTREAM_TOO_MANY_REDIRECTS");
      const nextUrl = new URL(loc, new URL(current));
      const guard = await assertPublicHttpUrl(nextUrl.href);
      if (!guard.ok) throw new Error(`WEB_ADDRESS_REJECTED: ${guard.reason}`);
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      current = nextUrl.href;
    }
  }

  let current = new URL(String(url));
  let method = (init.method ?? "GET").toUpperCase();
  let bodyBuf = normalizeBody(init.body);
  const redirectMode = init.redirect ?? "follow";
  const signal = init.signal ?? undefined;

  for (let hop = 0; ; hop++) {
    const res = await sendOnceViaProxy(proxy, current, method, init.headers, bodyBuf, signal);
    if (redirectMode !== "follow" || !REDIRECT_STATUSES.has(res.status)) {
      return res;
    }
    if (hop >= MAX_REDIRECTS) throw new Error("UPSTREAM_TOO_MANY_REDIRECTS");
    const loc = res.headers.get("location");
    if (!loc) return res;
    const nextUrl = new URL(loc, current);
    const guard = await assertPublicHttpUrl(nextUrl.href);
    if (!guard.ok) throw new Error(`WEB_ADDRESS_REJECTED: ${guard.reason}`);
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
      method = "GET";
      bodyBuf = null;
    }
    current = nextUrl;
  }
}