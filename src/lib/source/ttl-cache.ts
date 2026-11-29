/** 简单内存缓存（带 TTL 与去重并发） */

export class TtlCache<T> {
  private store = new Map<string, { at: number; value: T }>();
  private inflight = new Map<string, Promise<T>>();
  constructor(
    private ttlMs: number,
    private capacity = 64,
  ) {}
  async get(key: string, loader: () => Promise<T>): Promise<T> {
    const hit = this.store.get(key);
    const now = Date.now();
    if (hit && now - hit.at < this.ttlMs) return hit.value;
    const running = this.inflight.get(key);
    if (running) return running;
    const p = loader()
      .then((v) => {
        this.put(key, v);
        return v;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
  /** 只查不加载：命中且未过期才返回 */
  peek(key: string): T | undefined {
    const hit = this.store.get(key);
    return hit && Date.now() - hit.at < this.ttlMs ? hit.value : undefined;
  }
  /** 直接写入（批量取到的结果按条写入时用） */
  set(key: string, value: T): void {
    this.put(key, value);
  }
  private put(key: string, value: T): void {
    if (this.store.size >= this.capacity) {
      const first = this.store.keys().next().value;
      if (first) this.store.delete(first);
    }
    this.store.set(key, { at: Date.now(), value });
  }
  invalidate(prefix?: string): void {
    if (!prefix) this.store.clear();
    else for (const k of [...this.store.keys()]) if (k.startsWith(prefix)) this.store.delete(k);
  }
}
