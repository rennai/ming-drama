/**
 * 登录失败限速与短期锁定（design.md §5.1 安全基线）。
 * 规则：
 *  - 同一 key（IP|用户名）10 分钟窗口内失败 5 次 → 锁定 15 分钟；
 *  - 锁定期间登录直接拒绝（不校验密码）；
 *  - 登录成功清零。
 * 纯逻辑与存储分离，时间可注入，便于单元测试。
 */

export const FAIL_WINDOW_MS = 10 * 60 * 1000;
export const MAX_FAILS = 5;
export const LOCK_MS = 15 * 60 * 1000;
/** 每 key 每分钟最多尝试次数（成功失败都算），超出返回 429 */
export const ATTEMPT_WINDOW_MS = 60 * 1000;
export const MAX_ATTEMPTS_PER_WINDOW = 20;

export interface ThrottleState {
  fails: number[];
  attempts: number[];
  lockedUntil: number;
}

export interface CheckResult {
  allowed: boolean;
  /** 剩余锁定秒数（locked 时有效） */
  retryAfterSec?: number;
  reason?: "locked" | "rate_limited";
}

export const MAX_THROTTLE_ENTRIES = 4096;

export interface ThrottleOptions {
  maxEntries?: number;
  maxAttemptsPerWindow?: number;
}

export class LoginThrottle {
  private store = new Map<string, ThrottleState>();
  private readonly maxEntries: number;
  private readonly maxAttempts: number;

  constructor(
    private now: () => number = () => Date.now(),
    opts: ThrottleOptions = {},
  ) {
    this.maxEntries = opts.maxEntries ?? MAX_THROTTLE_ENTRIES;
    this.maxAttempts = opts.maxAttemptsPerWindow ?? MAX_ATTEMPTS_PER_WINDOW;
  }

  private evictIfNeeded(t: number): void {
    if (this.store.size < this.maxEntries) return;
    for (const [k, s] of this.store.entries()) {
      const locked = s.lockedUntil > t;
      const hasRecentFail = s.fails.some((ts) => ts > t - FAIL_WINDOW_MS);
      const hasRecentAttempt = s.attempts.some((ts) => ts > t - ATTEMPT_WINDOW_MS);
      if (!locked && !hasRecentFail && !hasRecentAttempt) {
        this.store.delete(k);
      }
    }
    while (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
  }

  private entry(key: string): ThrottleState {
    let s = this.store.get(key);
    if (!s) {
      this.evictIfNeeded(this.now());
      s = { fails: [], attempts: [], lockedUntil: 0 };
      this.store.set(key, s);
    }
    return s;
  }

  /** 登录尝试前调用 */
  check(key: string): CheckResult {
    const t = this.now();
    const s = this.entry(key);
    if (s.lockedUntil > t) {
      return {
        allowed: false,
        retryAfterSec: Math.ceil((s.lockedUntil - t) / 1000),
        reason: "locked",
      };
    }
    if (s.lockedUntil !== 0 && s.lockedUntil <= t) {
      // 锁定过期：清空失败史，给一次全新窗口
      s.lockedUntil = 0;
      s.fails = [];
    }
    s.attempts = s.attempts.filter((ts) => ts > t - ATTEMPT_WINDOW_MS);
    if (s.attempts.length >= this.maxAttempts) {
      return { allowed: false, retryAfterSec: 60, reason: "rate_limited" };
    }
    return { allowed: true };
  }

  /** 记录一次尝试（成功与否都计入频控窗口） */
  recordAttempt(key: string): void {
    const t = this.now();
    const s = this.entry(key);
    s.attempts = s.attempts.filter((ts) => ts > t - ATTEMPT_WINDOW_MS);
    s.attempts.push(t);
  }

  /** 登录失败时调用 */
  recordFailure(key: string): { locked: boolean } {
    const t = this.now();
    const s = this.entry(key);
    s.fails = s.fails.filter((ts) => ts > t - FAIL_WINDOW_MS);
    s.fails.push(t);
    if (s.fails.length >= MAX_FAILS) {
      s.lockedUntil = t + LOCK_MS;
      return { locked: true };
    }
    return { locked: false };
  }

  /** 登录成功时调用 */
  recordSuccess(key: string): void {
    this.store.delete(key);
  }

  /** 测试/运维辅助 */
  reset(): void {
    this.store.clear();
  }

  peek(key: string): ThrottleState | undefined {
    return this.store.get(key);
  }

  get size(): number {
    return this.store.size;
  }
}

const globalStore = globalThis as unknown as {
  __mingdramaThrottle?: LoginThrottle;
  __mingdramaIpThrottle?: LoginThrottle;
  __mingdramaRegThrottle?: LoginThrottle;
};
export function getLoginThrottle(): LoginThrottle {
  if (!globalStore.__mingdramaThrottle) {
    globalStore.__mingdramaThrottle = new LoginThrottle();
  }
  return globalStore.__mingdramaThrottle;
}

export function getIpLoginThrottle(): LoginThrottle {
  if (!globalStore.__mingdramaIpThrottle) {
    globalStore.__mingdramaIpThrottle = new LoginThrottle(() => Date.now(), {
      maxAttemptsPerWindow: 300,
    });
  }
  return globalStore.__mingdramaIpThrottle;
}

export function getRegisterThrottle(): LoginThrottle {
  if (!globalStore.__mingdramaRegThrottle) {
    globalStore.__mingdramaRegThrottle = new LoginThrottle(() => Date.now(), {
      maxAttemptsPerWindow: 20,
    });
  }
  return globalStore.__mingdramaRegThrottle;
}
