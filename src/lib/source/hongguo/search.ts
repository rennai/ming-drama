import { CookieJar, JSDOM, VirtualConsole, requestInterceptor } from "jsdom";
import { assertPublicHttpUrl } from "@/lib/media-guard";
import { upstreamFetch } from "@/lib/upstream-proxy";
import type { SeriesSummary } from "../types";
import { normalizeItem, type RawItem } from "./catalog";
import { TtlCache, WEB_ORIGIN, WEB_UA, webGet } from "./web-base";

/**
 * 官网搜索（行为规格 docs/source-spec.md §2）：
 * 官网搜索接口 `/api/search/result` 受字节客户端安全 SDK（sdk-glue.js / bdms）风控保护，
 * 直接裸请求返回 HTTP 444。此处在隔离的 jsdom 沙箱中加载官网自身的公共 sdk-glue.js，
 * 由其生成合规的 msToken 与 a_bogus 后发起查询；若页面未启用 sdk-glue 则回落直连。
 */
export class HongguoSearchError extends Error {
  constructor(
    public kind: "timeout" | "upstream" | "format" | "input" | "empty",
    message: string,
  ) {
    super(message);
  }
}

interface SearchResp {
  searchList?: (RawItem & { video_data?: RawItem })[];
  totalCount?: number;
  pageNum?: number;
  code?: unknown;
}

const searchCache = new TtlCache<SeriesSummary[]>(60_000, 30);

const SESSION_TTL_MS = 20 * 60_000;
const SESSION_IDLE_MS = 5 * 60_000;
const INIT_TIMEOUT_MS = 10_000;
const MAX_GLUE_BYTES = 2 * 1024 * 1024;
const TELEMETRY_HOST_RE = /^(?:mon|mcs|vcs|abtestvm)\.(?:zijieapi|bytedance)\.com$/i;

/** 从 HTML 中提取 sdk-glue.js 地址 */
export function extractSdkGlueUrl(html: string): string | null {
  const m = html.match(/<script[^>]*\bsrc=["']([^"']*sdk-glue[^"']*\.js(?:\?[^"']*)?)["']/i);
  if (!m?.[1]) return null;
  const raw = m[1];
  if (raw.startsWith("//")) return `https:${raw}`;
  if (raw.startsWith("/")) return `${WEB_ORIGIN}${raw}`;
  return raw;
}

/** 从 HTML 中提取 `window._SdkGlueInit({...})` 的配置对象字面量（括号配对，字符串感知） */
export function extractSdkGlueInitArg(html: string): string | null {
  const idx = html.indexOf("_SdkGlueInit(");
  if (idx < 0) return null;
  const start = html.indexOf("{", idx);
  if (start < 0) return null;
  let depth = 0;
  let inStr: string | null = null;
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "'") inStr = c;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  return null;
}

function installCanvasStub(win: JSDOM["window"]): void {
  const noop = () => {};
  const ctxMock = new Proxy(
    {
      fillRect: noop,
      fillText: noop,
      strokeText: noop,
      arc: noop,
      beginPath: noop,
      closePath: noop,
      fill: noop,
      measureText: () => ({ width: 42 }),
      getImageData: () => ({ data: new Uint8ClampedArray(16) }),
      createLinearGradient: () => ({ addColorStop: noop }),
      getParameter: (p: number) =>
        p === 37445
          ? "Google Inc. (Apple)"
          : p === 37446
            ? "ANGLE (Apple, Apple M1, OpenGL 4.1)"
            : "WebGL 1.0",
      getExtension: () => ({ UNMASKED_VENDOR_WEBGL: 37445, UNMASKED_RENDERER_WEBGL: 37446 }),
      getSupportedExtensions: () => ["WEBGL_debug_renderer_info"],
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop as keyof typeof target];
        return noop;
      },
    },
  );
  win.HTMLCanvasElement.prototype.getContext = (() => ctxMock) as unknown as typeof win.HTMLCanvasElement.prototype.getContext;
  win.HTMLCanvasElement.prototype.toDataURL = () =>
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
}

class BdmsSearchSession {
  private dom: JSDOM | null = null;
  private initPromise: Promise<"bdms" | "direct"> | null = null;
  private createdAt = 0;
  private generation = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  private touchIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.close();
    }, SESSION_IDLE_MS);
    this.idleTimer.unref?.();
  }

  close(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.dom) {
      try {
        this.dom.window.close();
      } catch {
        /* ignore close errors */
      }
      this.dom = null;
    }
    this.initPromise = null;
    this.createdAt = 0;
  }

  private closeIfGeneration(gen: number): void {
    if (this.generation === gen) this.close();
  }

  private async ensure(): Promise<{ mode: "bdms" | "direct"; gen: number }> {
    if (this.dom && Date.now() - this.createdAt < SESSION_TTL_MS) {
      this.touchIdle();
      return { mode: "bdms", gen: this.generation };
    }
    if (this.dom) this.close();
    if (!this.initPromise) {
      this.initPromise = this.initialize().finally(() => {
        this.initPromise = null;
      });
    }
    const mode = await this.initPromise;
    return { mode, gen: this.generation };
  }

  private async initialize(): Promise<"bdms" | "direct"> {
    const searchPageUrl = `${WEB_ORIGIN}/search`;
    const guardPage = await assertPublicHttpUrl(searchPageUrl);
    if (!guardPage.ok) throw new Error(`WEB_ADDRESS_REJECTED: ${guardPage.reason}`);

    const pageRes = await upstreamFetch(searchPageUrl, {
      signal: AbortSignal.timeout(INIT_TIMEOUT_MS),
      headers: {
        "user-agent": WEB_UA,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "zh-CN,zh;q=0.9",
      },
    });
    if (!pageRes.ok) throw new Error(`WEB_HTTP_${pageRes.status}`);
    const html = await pageRes.text();

    const glueUrl = extractSdkGlueUrl(html);
    const initArg = extractSdkGlueInitArg(html);
    if (!glueUrl || !initArg) {
      return "direct";
    }

    const guardGlue = await assertPublicHttpUrl(glueUrl);
    if (!guardGlue.ok) throw new Error(`WEB_ADDRESS_REJECTED: ${guardGlue.reason}`);

    const glueRes = await upstreamFetch(glueUrl, {
      signal: AbortSignal.timeout(INIT_TIMEOUT_MS),
      headers: { "user-agent": WEB_UA, referer: searchPageUrl },
    });
    if (!glueRes.ok) throw new Error(`SDK_GLUE_HTTP_${glueRes.status}`);
    const glueBuf = Buffer.from(await glueRes.arrayBuffer());
    if (glueBuf.length > MAX_GLUE_BYTES) throw new Error("SDK_GLUE_TOO_LARGE");
    const glueCode = glueBuf.toString("utf8");

    const cookieJar = new CookieJar();
    const setCookies = pageRes.headers.getSetCookie?.() ?? [];
    for (const sc of setCookies) {
      await cookieJar.setCookie(sc, searchPageUrl).catch(() => {});
    }

    const virtualConsole = new VirtualConsole();
    const interceptor = requestInterceptor(async (request) => {
      let parsed: URL;
      try {
        parsed = new URL(request.url);
      } catch {
        return new Response("", { status: 400 });
      }
      if (TELEMETRY_HOST_RE.test(parsed.hostname)) {
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      }
      const guard = await assertPublicHttpUrl(request.url);
      if (!guard.ok) {
        return new Response("", { status: 403 });
      }
      return undefined;
    });

    const dom = new JSDOM("<!DOCTYPE html><html><head></head><body></body></html>", {
      url: searchPageUrl,
      referrer: `${WEB_ORIGIN}/`,
      resources: {
        userAgent: WEB_UA,
        interceptors: [interceptor],
      },
      cookieJar,
      virtualConsole,
      runScripts: "dangerously",
      pretendToBeVisual: true,
    });

    const w = dom.window;
    installCanvasStub(w);

    w.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const parsed = new URL(url, searchPageUrl);
      if (TELEMETRY_HOST_RE.test(parsed.hostname)) {
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      }
      const guard = await assertPublicHttpUrl(parsed.toString());
      if (!guard.ok) {
        throw new Error(`WEB_ADDRESS_REJECTED: ${guard.reason}`);
      }
      const method = init.method ?? (typeof input === "object" && "method" in input ? input.method : "GET");
      const body = init.body !== undefined ? init.body : undefined;
      const headers = new Headers(
        init.headers ?? (typeof input === "object" && "headers" in input ? input.headers : undefined),
      );
      if (!headers.has("user-agent")) headers.set("user-agent", WEB_UA);
      if (parsed.hostname === "hongguoduanju.com" || parsed.hostname.endsWith(".hongguoduanju.com")) {
        const cookieStr = await cookieJar.getCookieString(parsed.toString());
        if (cookieStr) headers.set("cookie", cookieStr);
        if (!headers.has("referer")) headers.set("referer", searchPageUrl);
      }
      const r = await upstreamFetch(parsed.toString(), {
        method,
        body,
        headers,
        signal: init.signal,
      });
      for (const sc of r.headers.getSetCookie?.() ?? []) {
        await cookieJar.setCookie(sc, parsed.toString()).catch(() => {});
      }
      return r;
    }) as typeof w.fetch;
    w.Request = globalThis.Request;
    w.Response = globalThis.Response;
    w.Headers = globalThis.Headers;

    try {
      const glueScript = w.document.createElement("script");
      glueScript.textContent = glueCode;
      w.document.head.appendChild(glueScript);

      const initScript = w.document.createElement("script");
      initScript.textContent = `window._SdkGlueInit && window._SdkGlueInit(${initArg});`;
      w.document.head.appendChild(initScript);

      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline && !w.bdms) {
        await new Promise((r) => setTimeout(r, 40));
      }
      if (!w.bdms) {
        throw new Error("BDMS_INIT_TIMEOUT");
      }
      await new Promise((r) => setTimeout(r, 150));
      // 脚本执行完成且 bdms 已挂上 window，释放 DOM 中 1.5–2MB 脚本文本副本
      glueScript.remove();
      initScript.remove();

      this.dom = dom;
      this.createdAt = Date.now();
      this.generation += 1;
      this.touchIdle();
      return "bdms";
    } catch (e) {
      try {
        dom.window.close();
      } catch {
        /* ignore */
      }
      throw e;
    }
  }

  async getJsonText(url: string, timeoutMs: number): Promise<string> {
    const runOnce = async (): Promise<{ status: number; text: string; gen: number }> => {
      const { mode, gen } = await this.ensure();
      if (mode === "direct" || !this.dom) {
        const text = await webGet(url, {
          accept: "application/json, text/plain, */*",
          timeoutMs,
        });
        return { status: 200, text, gen };
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await this.dom.window.fetch(url, {
          signal: controller.signal,
          headers: { accept: "application/json, text/plain, */*" },
        });
        const text = await res.text();
        return { status: res.status, text, gen };
      } finally {
        clearTimeout(timer);
      }
    };

    const first = await runOnce();
    if (first.status === 403 || first.status === 444) {
      // 会话过期或被风控拦截：仅当世代仍未变更时关闭重建重试，防并发误杀新沙箱
      this.closeIfGeneration(first.gen);
      const second = await runOnce();
      if (second.status < 200 || second.status >= 300) {
        throw new Error(`WEB_HTTP_${second.status}`);
      }
      return second.text;
    }
    if (first.status < 200 || first.status >= 300) {
      throw new Error(`WEB_HTTP_${first.status}`);
    }
    return first.text;
  }
}

const g = globalThis as unknown as { __mingdramaSearchSession?: BdmsSearchSession };

function getSearchSession(): BdmsSearchSession {
  if (!g.__mingdramaSearchSession) {
    g.__mingdramaSearchSession = new BdmsSearchSession();
  }
  return g.__mingdramaSearchSession;
}

/** 关闭官网搜索沙箱会话（用于脚本退出或测试清理） */
export function closeSearchSession(): void {
  g.__mingdramaSearchSession?.close();
}

export async function searchWeb(keyword: string, page = 1): Promise<SeriesSummary[]> {
  const kw = keyword.normalize("NFKC").trim();
  if (!kw || kw.length > 200) throw new HongguoSearchError("input", "关键词不合法");
  if (page < 1 || page > 50) throw new HongguoSearchError("input", "页码不合法");
  const url = `${WEB_ORIGIN}/api/search/result?aid=8662&query=${encodeURIComponent(kw)}&page=${page}`;
  return searchCache.get(`${kw}|${page}`, async () => {
    let attempt = 0;
    for (;;) {
      try {
        const text = await getSearchSession().getJsonText(url, 12_000);
        if (!text.trim()) throw new HongguoSearchError("empty", "空响应(疑似风控)");
        if (text.trimStart().startsWith("<")) throw new HongguoSearchError("format", "返回了网页而非 JSON");
        const data = JSON.parse(text) as SearchResp;
        if (typeof data.code === "string") throw new HongguoSearchError("upstream", `code=${data.code}`);
        const list = data.searchList ?? [];
        return list
          .map((entry) => normalizeItem(entry.video_data ?? entry))
          .filter((x): x is SeriesSummary => x !== null);
      } catch (e) {
        if (e instanceof HongguoSearchError) {
          // 仅超时类重试一次
          if (e.kind === "timeout" && attempt < 1) {
            attempt++;
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            continue;
          }
          throw e;
        }
        const msg = e instanceof Error ? e.message : String(e);
        if (/abort|timeout/i.test(msg) && attempt < 1) {
          attempt++;
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        if (/WEB_HTTP_429/.test(msg)) throw new HongguoSearchError("upstream", "搜索过于频繁");
        if (/WEB_HTTP_5/.test(msg)) throw new HongguoSearchError("upstream", "搜索暂不可用");
        throw new HongguoSearchError("upstream", msg);
      }
    }
  });
}
