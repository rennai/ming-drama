/** 内存缓存（LRU + TTL + 可选 SWR 后台刷新 + 并发去重） */

export interface CacheGetOptions<T> {
  /** 返回 false 时不写入缓存（如上游瞬态空列表），仍正常返回本次结果 */
  shouldCache?: (value: T) => boolean;
}

export class TtlCache<T> {
  private store = new Map<string, { at: number; value: T }>();
  private inflight = new Map<string, Promise<T>>();
  constructor(
    private ttlMs: number,
    private capacity = 64,
    /** 软过期时长（毫秒）：超过 staleMs 但未超 ttlMs 时秒返旧值并后台静默刷新 */
    private staleMs?: number,
  ) {}
  async get(key: string, loader: () => Promise<T>, opts?: CacheGetOptions<T>): Promise<T> {
    const hit = this.store.get(key);
    const now = Date.now();
    if (hit) {
      const age = now - hit.at;
      if (age < this.ttlMs) {
        // LRU 刷新访问顺序
        this.store.delete(key);
        this.store.set(key, hit);
        if (this.staleMs !== undefined && age >= this.staleMs && !this.inflight.has(key)) {
          // SWR：后台静默刷新，失败不覆盖已有陈旧缓存
          void this.runLoader(key, loader, opts).catch(() => {});
        }
        return hit.value;
      }
      this.store.delete(key);
    }
    const running = this.inflight.get(key);
    if (running) return running;
    return this.runLoader(key, loader, opts);
  }
  private runLoader(key: string, loader: () => Promise<T>, opts?: CacheGetOptions<T>): Promise<T> {
    const p = loader()
      .then((v) => {
        if (!opts?.shouldCache || opts.shouldCache(v)) {
          this.put(key, v);
        }
        return v;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
  /** 只查不加载：命中且未过期才返回 */
  peek(key: string): T | undefined {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.at >= this.ttlMs) {
      this.store.delete(key);
      return undefined;
    }
    return hit.value;
  }
  /** 直接写入（批量取到的结果按条写入时用） */
  set(key: string, value: T): void {
    this.put(key, value);
  }
  private put(key: string, value: T): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.capacity) {
      const first = this.store.keys().next().value;
      if (first !== undefined) this.store.delete(first);
    }
    this.store.set(key, { at: Date.now(), value });
  }
  /** 删除单条缓存 */
  delete(key: string): void {
    this.store.delete(key);
  }
  invalidate(prefix?: string): void {
    if (!prefix) this.store.clear();
    else for (const k of [...this.store.keys()]) if (k.startsWith(prefix)) this.store.delete(k);
  }
}
