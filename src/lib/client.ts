"use client";

/**
 * fetch 适配层：页面组件统一经此访问 /api/*（对照基准：原型 preload API 清单 → REST）。
 * 未登录（401）时跳转登录页。
 */

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function handle(res: Response): Promise<unknown> {
  if (res.status === 401) {
    if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
      const from = encodeURIComponent(window.location.pathname);
      window.location.href = `/login?from=${from}`;
    }
    throw new ApiError("UNAUTHORIZED", "未登录或会话已过期", 401);
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; message?: string };
    throw new ApiError(d.error ?? "HTTP_ERROR", d.message ?? `请求失败（${res.status}）`, res.status);
  }
  return data;
}

export interface FetchInitOptions {
  /** 页面卸载（pagehide/切后台）时上报进度用：keepalive 让请求在页面关闭后仍发出去 */
  keepalive?: boolean;
  /** 组件卸载/快切 Tab 时取消在途请求（AbortController.signal） */
  signal?: AbortSignal;
}

export const api = {
  async get<T>(path: string, opts?: FetchInitOptions): Promise<T> {
    return (await handle(await fetch(path, { credentials: "same-origin", signal: opts?.signal }))) as T;
  },
  async post<T>(path: string, body?: unknown, opts?: FetchInitOptions): Promise<T> {
    return (await handle(
      await fetch(path, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: body === undefined ? "{}" : JSON.stringify(body),
        keepalive: opts?.keepalive,
        signal: opts?.signal,
      }),
    )) as T;
  },
  async put<T>(path: string, body?: unknown): Promise<T> {
    return (await handle(
      await fetch(path, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: body === undefined ? "{}" : JSON.stringify(body),
      }),
    )) as T;
  },
  async patch<T>(path: string, body?: unknown): Promise<T> {
    return (await handle(
      await fetch(path, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: body === undefined ? "{}" : JSON.stringify(body),
      }),
    )) as T;
  },
  async del<T>(path: string): Promise<T> {
    return (await handle(await fetch(path, { method: "DELETE", credentials: "same-origin" }))) as T;
  },
};

/** 首个来源（红果）的 id：它的剧集地址不带来源参数，保持原样 */
const DEFAULT_SOURCE = "hongguo";

/**
 * 给地址带上来源（?source=）。剧集不属于首个来源时，页面跳转和详情、取链等接口都要带上，
 * 后台据此选来源；首个来源或不带来源时原样返回。
 */
export function withSource(path: string, source?: string | null): string {
  if (!source || source === DEFAULT_SOURCE) return path;
  return `${path}${path.includes("?") ? "&" : "?"}source=${encodeURIComponent(source)}`;
}

/**
 * 路由参数里的剧号。框架给出的是地址编码后的形式（西饭剧号里的冒号会变成 %3A），
 * 存记录、发请求前还原，记录里才是原始剧号。
 */
export function routeId(raw: string | string[] | undefined): string {
  const s = Array.isArray(raw) ? raw[0] : raw;
  if (!s) return "";
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export interface Me {
  user: { id: string; name: string; username: string | null; role: string };
  session: { expiresAt: string };
}

export interface Prefs {
  theme: "system" | "light" | "dark";
  uiScale: "normal" | "large";
  defaultQuality: string;
  speedStep: number;
  shortcuts?: Record<string, string>;
  downloadTemplate: string;
  notifyNewEp: boolean;
  checkUpdateScope?: "all" | "top-season" | "unfinished" | "exclude-low";
  volume?: number;
  muted?: boolean;
}

/** 相对时间文案（今天 HH:mm / 昨天 HH:mm / N 天前 / 上周 / MM-DD） */
export function relTime(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const dayMs = 86400_000;
  const diffDays = Math.floor((dayStart.getTime() - new Date(ts).setHours(0, 0, 0, 0)) / dayMs);
  if (diffDays <= 0) return `今天 ${hm}`;
  if (diffDays === 1) return `昨天 ${hm}`;
  if (diffDays < 7) return `${diffDays} 天前`;
  if (diffDays < 30) return "上周";
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
