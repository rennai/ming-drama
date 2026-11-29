"use client";

import { api } from "@/lib/client";
import type { SourceEntry } from "@/lib/source";
import type { CatalogResult, FilterOption, SeriesSummary } from "@/lib/source/types";

/**
 * 客户端目录共享内存缓存（首页 / 找剧页复用）：
 *  - meta（/api/catalog/meta）：5 分钟 TTL + inflight 去重，消除页面切换与详情返回时的串行瀑布；
 *  - catalog 列表：2 分钟新鲜期（直接命中不发请求）+ 10 分钟陈旧期（SWR 秒上屏并后台静默刷新），LRU 上限 100 条；
 *  - dynamic genres（各来源频道的动态题材列表）：跨卸载保留，切回频道或详情返回零闪烁；
 *  - 仅缓存非空且未失败的结果；登出整页跳转 /login 自然释放，管理后台修改来源配置时显式清空。
 */

export interface CatalogMeta {
  sources: SourceEntry[];
}

export interface CatalogListEntry {
  items: SeriesSummary[];
  hasMore: boolean;
  totalPages?: number;
  genres?: FilterOption[];
}

const META_TTL_MS = 5 * 60_000;
const LIST_FRESH_MS = 2 * 60_000;
const LIST_TTL_MS = 10 * 60_000;
const LIST_CAPACITY = 100;

let metaStore: { value: CatalogMeta; at: number } | null = null;
let metaInflight: Promise<CatalogMeta> | null = null;

const listStore = new Map<string, { value: CatalogListEntry; at: number }>();
const genreStore: Record<string, FilterOption[]> = {};

export function catalogCacheKey(opts: {
  source: string;
  category: string;
  genre?: string;
  sort?: string;
  page?: number;
}): string {
  return `${opts.source}|${opts.category}|${opts.genre ?? ""}|${opts.sort || "hot"}|${opts.page ?? 1}`;
}

export function readCatalogMeta(): CatalogMeta | null {
  if (!metaStore) return null;
  if (Date.now() - metaStore.at >= META_TTL_MS) {
    metaStore = null;
    return null;
  }
  return metaStore.value;
}

export function writeCatalogMeta(meta: CatalogMeta): void {
  if (meta.sources.length === 0) return;
  metaStore = { value: meta, at: Date.now() };
}

/** 取目录元信息：命中 5 分钟缓存直接返回，并发调用共享同一在途请求 */
export async function fetchCatalogMeta(): Promise<CatalogMeta> {
  const hit = readCatalogMeta();
  if (hit) return hit;
  if (metaInflight) return metaInflight;
  const p = api
    .get<CatalogMeta>("/api/catalog/meta")
    .then((m) => {
      writeCatalogMeta(m);
      return m;
    })
    .finally(() => {
      metaInflight = null;
    });
  metaInflight = p;
  return p;
}

/** 读取目录列表缓存；命中陈旧期（2~10 分钟）时 stale=true，调用方可先上屏再后台静默刷新 */
export function readCatalogList(key: string): { entry: CatalogListEntry; stale: boolean } | null {
  const hit = listStore.get(key);
  if (!hit) return null;
  const age = Date.now() - hit.at;
  if (age >= LIST_TTL_MS) {
    listStore.delete(key);
    return null;
  }
  // LRU 刷新访问顺序
  listStore.delete(key);
  listStore.set(key, hit);
  return { entry: hit.value, stale: age >= LIST_FRESH_MS };
}

export function writeCatalogList(key: string, result: CatalogResult): void {
  if (result.failed || result.items.length === 0) return;
  if (listStore.has(key)) {
    listStore.delete(key);
  } else if (listStore.size >= LIST_CAPACITY) {
    const first = listStore.keys().next().value;
    if (first !== undefined) listStore.delete(first);
  }
  listStore.set(key, {
    at: Date.now(),
    value: {
      items: result.items,
      hasMore: result.hasMore,
      ...(result.totalPages !== undefined ? { totalPages: result.totalPages } : {}),
      ...(result.genres?.length ? { genres: result.genres } : {}),
    },
  });
}

export function readGenreMap(): Record<string, FilterOption[]> {
  return { ...genreStore };
}

export function writeGenres(dynamicKey: string, genres: FilterOption[]): void {
  if (!dynamicKey || genres.length === 0) return;
  genreStore[dynamicKey] = genres;
}

/** 管理后台修改来源开关或自定义源后清空前端目录缓存 */
export function clearCatalogCache(): void {
  metaStore = null;
  metaInflight = null;
  listStore.clear();
  for (const k of Object.keys(genreStore)) delete genreStore[k];
}
