/**
 * 剧集级播放偏好共享存储（倍速 / 清晰度 / 窄屏横屏态）：
 *  - 详情页选清晰度后点播自动带入播放页，播放页内切换清晰度/倍速/横竖屏跨集保持；
 *  - 内存 Map + sessionStorage 兜底（上限 32 条 LRU），刷新播放页不丢设置，换剧恢复默认。
 */

export interface SeriesPlayPref {
  speed?: string;
  quality?: string;
  landscape?: boolean;
}

const STORAGE_KEY = "mingdrama:seriesPlayPrefs";
const MAX_ENTRIES = 32;
const DEFAULT_SOURCE = "hongguo";

const mem = new Map<string, SeriesPlayPref>();
let hydrated = false;

/** 归一化剧集偏好键：空来源与默认源 hongguo 统一归为 hongguo:<sid>，确保详情页与播放页一致 */
export function seriesPrefKey(sid: string, source?: string | null): string {
  const src = !source || source === DEFAULT_SOURCE ? DEFAULT_SOURCE : source;
  return `${src}:${sid}`;
}

function hydrate(): void {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const entries = JSON.parse(raw) as [string, SeriesPlayPref][];
    if (!Array.isArray(entries)) return;
    for (const [k, v] of entries) {
      if (typeof k === "string" && v && typeof v === "object") {
        mem.set(k, v);
      }
    }
  } catch {
    /* 隐私模式或数据损坏时忽略 */
  }
}

function persist(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(mem.entries())));
  } catch {
    /* 存储受限时忽略 */
  }
}

export function getSeriesPlayPref(key: string): SeriesPlayPref {
  hydrate();
  const hit = mem.get(key);
  if (!hit) return {};
  // 刷新 LRU 顺序
  mem.delete(key);
  mem.set(key, hit);
  return hit;
}

export function patchSeriesPlayPref(key: string, patch: Partial<SeriesPlayPref>): SeriesPlayPref {
  hydrate();
  const prev = mem.get(key) ?? {};
  const next: SeriesPlayPref = { ...prev, ...patch };
  mem.delete(key);
  if (mem.size >= MAX_ENTRIES) {
    const oldest = mem.keys().next().value;
    if (oldest !== undefined) mem.delete(oldest);
  }
  mem.set(key, next);
  persist();
  return next;
}

/** 测试用：清空内存缓存与 sessionStorage 状态 */
export function resetSeriesPlayPrefsForTest(): void {
  mem.clear();
  hydrated = false;
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }
}
