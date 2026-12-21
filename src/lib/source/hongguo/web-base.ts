import { createHash } from "node:crypto";
import { assertPublicHttpUrl } from "@/lib/media-guard";
import { readResponseBytesWithLimit } from "@/lib/safe-fetch";
import { upstreamFetch } from "@/lib/upstream-proxy";

/** 官网请求公共档案（行为规格 docs/source-spec.md §1） */
export const WEB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
export const WEB_ORIGIN = "https://hongguoduanju.com";

export interface FetchOpts {
  timeoutMs?: number;
  maxBytes?: number;
  accept?: string;
  referer?: string;
}

/** 官网线 GET：超时 + 大小上限 + 公网校验（DNS 层面） */
export async function webGet(url: string, opts: FetchOpts = {}): Promise<string> {
  const guard = await assertPublicHttpUrl(url);
  if (!guard.ok) throw new Error(`WEB_ADDRESS_REJECTED: ${guard.reason}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 10_000);
  try {
    const res = await upstreamFetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "user-agent": WEB_UA,
        accept: opts.accept ?? "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        "accept-language": "zh-CN,zh;q=0.9",
        referer: opts.referer ?? `${WEB_ORIGIN}/`,
        "cache-control": "no-cache",
      },
    });
    if (!res.ok) throw new Error(`WEB_HTTP_${res.status}`);
    const cap = opts.maxBytes ?? 8 * 1024 * 1024;
    const buf = await readResponseBytesWithLimit(res, cap, controller.signal);
    return buf.toString("utf8");
  } finally {
    clearTimeout(timer);
  }
}

/** 从 HTML 中提取 `_ROUTER_DATA = {…}` JSON（括号配对，字符串感知） */
export function extractRouterData(html: string): Record<string, unknown> | null {
  const marker = html.indexOf("_ROUTER_DATA");
  if (marker < 0) return null;
  const start = html.indexOf("{", marker);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let j = start; j < html.length; j++) {
    const c = html[j]!;
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, j + 1)) as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** 提取页面 ld+json（含 VideoObject contentUrl） */
export function extractLdJson(html: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    try {
      out.push(JSON.parse(m[1]!) as Record<string, unknown>);
    } catch {
      /* 跳过坏块 */
    }
  }
  return out;
}

/** 简单内存缓存（各来源共用） */
export { TtlCache } from "../ttl-cache";

export function md5Hex(s: string): string {
  return createHash("md5").update(s).digest("hex");
}
