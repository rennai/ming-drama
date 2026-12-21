import { describe, expect, it } from "vitest";
import { LoginThrottle, MAX_FAILS, LOCK_MS, FAIL_WINDOW_MS } from "@/lib/auth-lock";

describe("登录限速与锁定（design.md §5.1）", () => {
  it("失败 5 次后锁定 15 分钟", () => {
    const now = 1_000_000;
    const t = new LoginThrottle(() => now);
    const key = "ip|user";
    for (let i = 0; i < MAX_FAILS - 1; i++) {
      t.recordAttempt(key);
      const r = t.recordFailure(key);
      expect(r.locked).toBe(false);
    }
    t.recordAttempt(key);
    const r = t.recordFailure(key);
    expect(r.locked).toBe(true);
    const gate = t.check(key);
    expect(gate.allowed).toBe(false);
    expect(gate.reason).toBe("locked");
    expect(gate.retryAfterSec).toBe(Math.ceil(LOCK_MS / 1000));
  });

  it("锁定过期后恢复并可重新累计", () => {
    let now = 1_000_000;
    const t = new LoginThrottle(() => now);
    const key = "k";
    for (let i = 0; i < MAX_FAILS; i++) {
      t.recordAttempt(key);
      t.recordFailure(key);
    }
    expect(t.check(key).allowed).toBe(false);
    now += LOCK_MS + 1;
    expect(t.check(key).allowed).toBe(true);
    // 新一轮失败窗口重新计算
    for (let i = 0; i < MAX_FAILS; i++) {
      t.recordAttempt(key);
      t.recordFailure(key);
    }
    expect(t.check(key).allowed).toBe(false);
  });

  it("窗口外的旧失败不计入", () => {
    let now = 2_000_000;
    const t = new LoginThrottle(() => now);
    const key = "k";
    for (let i = 0; i < MAX_FAILS - 1; i++) {
      t.recordAttempt(key);
      t.recordFailure(key);
    }
    now += FAIL_WINDOW_MS + 1;
    t.recordAttempt(key);
    const r = t.recordFailure(key);
    expect(r.locked).toBe(false);
  });

  it("成功登录清零失败史", () => {
    const now = 3_000_000;
    const t = new LoginThrottle(() => now);
    const key = "k";
    for (let i = 0; i < MAX_FAILS - 1; i++) {
      t.recordAttempt(key);
      t.recordFailure(key);
    }
    t.recordSuccess(key);
    for (let i = 0; i < MAX_FAILS - 1; i++) {
      t.recordAttempt(key);
      const r = t.recordFailure(key);
      expect(r.locked).toBe(false);
    }
  });

  it("不同 key 互不影响", () => {
    const now = 4_000_000;
    const t = new LoginThrottle(() => now);
    for (let i = 0; i < MAX_FAILS; i++) {
      t.recordAttempt("a");
      t.recordFailure("a");
    }
    expect(t.check("a").allowed).toBe(false);
    expect(t.check("b").allowed).toBe(true);
  });

  it("高频尝试触发频控", () => {
    const now = 5_000_000;
    const t = new LoginThrottle(() => now);
    const key = "k";
    for (let i = 0; i < 20; i++) {
      t.recordAttempt(key);
    }
    const gate = t.check(key);
    expect(gate.allowed).toBe(false);
    expect(gate.reason).toBe("rate_limited");
  });

  it("超过容量上限时优先清理过期条目并按 LRU/插入序淘汰最旧键", () => {
    let now = 10_000;
    const t = new LoginThrottle(() => now, { maxEntries: 3 });
    t.recordFailure("old-expired");
    now += FAIL_WINDOW_MS + 1000; // old-expired 已过期
    t.recordFailure("active-1");
    t.recordFailure("active-2");
    expect(t.size).toBe(3);

    // 插入第 4 个键应先淘汰已过期的 old-expired，保留 active-1 与 active-2
    t.recordFailure("active-3");
    expect(t.size).toBe(3);
    expect(t.peek("old-expired")).toBeUndefined();
    expect(t.peek("active-1")).toBeDefined();

    // 全部仍活跃时淘汰最旧键 active-1
    t.recordFailure("active-4");
    expect(t.size).toBe(3);
    expect(t.peek("active-1")).toBeUndefined();
    expect(t.peek("active-4")).toBeDefined();
  });
});
