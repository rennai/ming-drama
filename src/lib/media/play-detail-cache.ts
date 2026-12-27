"use client";

import type { SeriesDetail } from "@/lib/source/types";

// 详情页点击播放时写入，播放页可在首帧直接使用；刷新失败仍保留已展示的数据。
const DETAIL_TTL_MS = 120_000;
const detailCache = new Map<string, { data: SeriesDetail; ts: number }>();
export const favCache = new Map<string, boolean>();

export function readDetailCache(seriesKey: string): SeriesDetail | null {
  const hit = detailCache.get(seriesKey);
  if (!hit) return null;
  if (Date.now() - hit.ts > DETAIL_TTL_MS) {
    detailCache.delete(seriesKey);
    return null;
  }
  return hit.data;
}

export function writeDetailCache(seriesKey: string, data: SeriesDetail): void {
  detailCache.delete(seriesKey);
  if (detailCache.size >= 16) {
    const oldest = detailCache.keys().next().value;
    if (oldest) detailCache.delete(oldest);
  }
  detailCache.set(seriesKey, { data, ts: Date.now() });
}
