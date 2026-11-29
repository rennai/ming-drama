import { afterEach, describe, expect, it, vi } from "vitest";
import { TtlCache } from "@/lib/source/ttl-cache";

describe("TtlCache（LRU + SWR + 并发去重）", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("并发请求共享同一次 loader 调用，新鲜期内直接命中缓存", async () => {
    const cache = new TtlCache<string>(10_000, 16, 2_000);
    let calls = 0;
    const loader = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return `v${calls}`;
    };

    const [a, b] = await Promise.all([cache.get("k1", loader), cache.get("k1", loader)]);
    expect(a).toBe("v1");
    expect(b).toBe("v1");
    expect(calls).toBe(1);

    expect(await cache.get("k1", loader)).toBe("v1");
    expect(calls).toBe(1);
  });

  it("shouldCache 返回 false 时不写入缓存，下次重新加载", async () => {
    const cache = new TtlCache<number[]>(10_000, 16);
    let calls = 0;
    const loader = async () => (++calls === 1 ? [] : [1, 2]);

    expect(await cache.get("empty", loader, { shouldCache: (v) => v.length > 0 })).toEqual([]);
    expect(cache.peek("empty")).toBeUndefined();
    expect(await cache.get("empty", loader, { shouldCache: (v) => v.length > 0 })).toEqual([1, 2]);
    expect(calls).toBe(2);
    expect(cache.peek("empty")).toEqual([1, 2]);
  });

  it("SWR：超过 staleMs 但未超 ttlMs 时秒返旧值并后台静默刷新", async () => {
    vi.useFakeTimers();
    const cache = new TtlCache<string>(10_000, 16, 2_000);
    let seq = 0;
    const loader = vi.fn(async () => `v${++seq}`);

    expect(await cache.get("k", loader)).toBe("v1");
    expect(loader).toHaveBeenCalledTimes(1);

    // 推进到陈旧期（3s：> 2s staleMs 且 < 10s ttlMs）
    vi.advanceTimersByTime(3_000);
    expect(await cache.get("k", loader)).toBe("v1");
    expect(loader).toHaveBeenCalledTimes(2);

    // 等待后台微任务写回新值
    await Promise.resolve();
    await Promise.resolve();
    expect(await cache.get("k", loader)).toBe("v2");
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("SWR 后台刷新失败时保留原有陈旧缓存，不抛出未处理异常", async () => {
    vi.useFakeTimers();
    const cache = new TtlCache<string>(10_000, 16, 2_000);
    const okLoader = vi.fn(async () => "stable");
    const badLoader = vi.fn(async () => {
      throw new Error("UPSTREAM_DOWN");
    });

    expect(await cache.get("k", okLoader)).toBe("stable");
    vi.advanceTimersByTime(3_000);
    expect(await cache.get("k", badLoader)).toBe("stable");
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.peek("k")).toBe("stable");
  });

  it("超出容量时按 LRU 淘汰最久未访问的键", async () => {
    const cache = new TtlCache<string>(10_000, 2);
    await cache.get("a", async () => "A");
    await cache.get("b", async () => "B");
    // 访问一次 a，使其比 b 更新
    await cache.get("a", async () => "A2");
    await cache.get("c", async () => "C");

    expect(cache.peek("a")).toBe("A");
    expect(cache.peek("b")).toBeUndefined();
    expect(cache.peek("c")).toBe("C");
  });
});
