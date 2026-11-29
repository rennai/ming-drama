import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  catalogCacheKey,
  clearCatalogCache,
  readCatalogList,
  readCatalogMeta,
  readGenreMap,
  writeCatalogList,
  writeCatalogMeta,
  writeGenres,
} from "@/lib/catalog-cache";
import type { CatalogResult } from "@/lib/source/types";

const sampleResult = (over: Partial<CatalogResult> = {}): CatalogResult => ({
  source: "hongguo",
  page: 1,
  hasMore: true,
  items: [
    {
      id: "1001",
      source: "hongguo",
      title: "样例短剧",
      cover: "https://img.example/1.jpg",
      tags: ["甜宠"],
      status: "fin",
      updatedEps: 60,
      totalEps: 60,
      heat: "12万",
    },
  ],
  ...over,
});

describe("前端共享目录缓存（catalog-cache）", () => {
  beforeEach(() => {
    clearCatalogCache();
  });
  afterEach(() => {
    vi.useRealTimers();
    clearCatalogCache();
  });

  it("列表缓存区分新鲜期（<2m）、陈旧期（2m~10m）与硬过期（>=10m）", () => {
    vi.useFakeTimers();
    const key = catalogCacheKey({ source: "hongguo", category: "ai-drama", page: 1 });
    writeCatalogList(key, sampleResult({ totalPages: 2 }));

    const fresh = readCatalogList(key);
    expect(fresh?.stale).toBe(false);
    expect(fresh?.entry.items).toHaveLength(1);
    expect(fresh?.entry.totalPages).toBe(2);

    vi.advanceTimersByTime(3 * 60_000);
    const stale = readCatalogList(key);
    expect(stale?.stale).toBe(true);
    expect(stale?.entry.items[0]?.id).toBe("1001");

    vi.advanceTimersByTime(8 * 60_000);
    expect(readCatalogList(key)).toBeNull();
  });

  it("失败或空列表不写入缓存，防止瞬态故障锁死界面", () => {
    const k1 = catalogCacheKey({ source: "hema", category: "全部", page: 1 });
    writeCatalogList(k1, sampleResult({ items: [] }));
    expect(readCatalogList(k1)).toBeNull();

    writeCatalogList(k1, sampleResult({ failed: true }));
    expect(readCatalogList(k1)).toBeNull();
  });

  it("clearCatalogCache 一并清空 meta、列表与动态题材映射", () => {
    writeCatalogMeta({
      sources: [
        { id: "hongguo", label: "红果", enabled: true, core: true, channels: [], categories: [], sorts: [] },
      ],
    });
    const key = catalogCacheKey({ source: "hongguo", category: "ai-drama" });
    writeCatalogList(key, sampleResult());
    writeGenres("hongguo:ai-drama", [{ id: "", label: "全部" }, { id: "sweet", label: "甜宠" }]);

    expect(readCatalogMeta()?.sources).toHaveLength(1);
    expect(readCatalogList(key)).not.toBeNull();
    expect(readGenreMap()["hongguo:ai-drama"]).toHaveLength(2);

    clearCatalogCache();
    expect(readCatalogMeta()).toBeNull();
    expect(readCatalogList(key)).toBeNull();
    expect(readGenreMap()).toEqual({});
  });
});
