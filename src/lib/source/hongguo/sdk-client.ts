import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { getDataDir, isFixedData } from "@/lib/env";
import { TtlCache } from "../ttl-cache";

/**
 * 可选外部签名服务客户端（行为规格 docs/source-spec.md §12）。
 * 签名服务由独立外部组件提供（不内置于本仓库）；
 * 这里只负责：发现外部入口、拉起子进程、按 JSONL 行协议一问一答，以及缓存、排队、超时与熔断。
 * 未配置或找不到入口时整条线路自动停用，取链照旧走官网线路。
 */

export interface SdkVideo {
  video: string;
  /** 上游给出的播放模型（原样） */
  model: Record<string, unknown>;
  /** 与 video_list 顺序对应的内容密钥（16 字节的十六进制；明文流为空串） */
  contentKeys: string[];
}

export interface SdkResolveResult {
  videos: Map<string, SdkVideo>;
  userAgent: string;
}

export interface SdkClient {
  /** 逐个返回取到模型的分集；服务进程失败或熔断中则整体抛错 */
  resolveMany(videos: readonly string[], contentType?: string): Promise<SdkResolveResult>;
  /** 只读缓存，不发请求（批量下载已经按批要过模型之后用） */
  cached(video: string, contentType?: string): SdkVideo | undefined;
  /** 手动重试取链时清掉当前分集模型缓存 */
  invalidate?(video: string, contentType?: string): void;
  /** 完整分集表（按集数顺序的分集编号，下标 i 对应第 i+1 集）。
   * 官网页面只列公开的前几集，其余集的编号从这里来；服务进程失败或熔断中则抛错。
   */
  episodeVids(seriesId: string): Promise<string[]>;
  /** 最近一次失败后是否处于降级/冷却窗口（用于公开集快速回退官网） */
  isDegraded?(): boolean;
  /** 只读状态快照（管理后台诊断用） */
  status?(): SdkSignerStatus;
  /** 把一次失败说清楚：错误码、服务进程报的阶段与原因、它标准错误的末尾 */
  describe(error: unknown): string;
}

export interface SdkSignerStatus {
  configured: boolean;
  enabled: boolean;
  running: boolean;
  state: "disabled" | "idle" | "ready" | "degraded" | "cooldown";
  cooldownRemainingMs: number;
  failStreak: number;
  lastError: string | null;
  lastErrorAt: number | null;
  idleMs: number;
  cacheDirReady: boolean;
}

export type SdkErrorCode =
  | "SDK_COOLDOWN"
  | "SDK_TIMEOUT"
  | "SDK_EXITED"
  | "SDK_BAD_RESPONSE"
  | "SDK_REJECTED";

export class SdkClientError extends Error {
  constructor(
    readonly code: SdkErrorCode,
    readonly detail = "",
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "SdkClientError";
  }
}

/** 一批最多几个分集（与服务进程的批量上限一致，一批共用一次证明值） */
export const SDK_BATCH = 8;
const MODEL_TTL_MS = 15 * 60_000;
const MODEL_CAPACITY = 128;
/** 分集表比模型稳定得多，缓存久一些 */
const EPISODE_LIST_TTL_MS = 10 * 60_000;
const EPISODE_LIST_CAPACITY = 64;
const REQUEST_TIMEOUT_MS = 45_000;
/** 刚拉起服务时的首个请求要等初始化与握手，放宽一些 */
const FIRST_REQUEST_TIMEOUT_MS = 120_000;
const BREAK_AFTER = 3;
const COOLDOWN_MS = 60_000;
const STDERR_TAIL = 4096;
const SERVICE_IDLE_MS = 5 * 60_000;
const MIN_SERVICE_IDLE_MS = 60_000;
const MAX_SERVICE_IDLE_MS = 3_600_000;
const CHILD_OLD_SPACE_MB = 192;
/** 发出终止信号后，服务进程这么多毫秒还没退就强杀（对齐上游 8.4 对它那层看护进程的加固） */
const KILL_GRACE_MS = 2_000;

/** 构建子进程环境变量：收紧 V8 堆上限以契合 2GB VPS */
export function buildSpawnEnv(baseEnv: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const existing = baseEnv.NODE_OPTIONS?.trim();
  const flag = `--max-old-space-size=${CHILD_OLD_SPACE_MB}`;
  const nodeOptions = existing
    ? existing.includes("--max-old-space-size=")
      ? existing
      : `${existing} ${flag}`
    : flag;
  return { ...baseEnv, NODE_OPTIONS: nodeOptions };
}

/** 解析外部签名服务闲置退出时长（默认 5 分钟，夹在 1–60 分钟之间） */
export function resolveServiceIdleMs(): number {
  const raw = process.env.MINGDRAMA_SDK_IDLE_MS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return SERVICE_IDLE_MS;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed)) return SERVICE_IDLE_MS;
  return Math.min(MAX_SERVICE_IDLE_MS, Math.max(MIN_SERVICE_IDLE_MS, parsed));
}

/** 测试里可替换的最小子进程形态 */
export interface ChildLike {
  stdin: {
    write(chunk: string | Uint8Array): boolean;
    on?(event: "error", listener: (err: Error) => void): unknown;
  };
  stdout: { on(event: "data", listener: (chunk: Buffer) => void): unknown };
  stderr: { on(event: "data", listener: (chunk: Buffer) => void): unknown };
  on(event: "exit", listener: (code: number | null, signal: string | null) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}

interface Reply {
  id?: number;
  ok?: boolean;
  models?: Record<string, unknown>;
  contentKeys?: Record<string, unknown>;
  /** 完整分集表（请求里带 series 时的响应） */
  vids?: unknown;
  userAgent?: string;
  stage?: string;
  error?: string;
}

/** 入口路径必须是存在的常规文件 */
function runnable(entry: string): boolean {
  try {
    return existsSync(entry) && statSync(entry).isFile();
  } catch {
    return false;
  }
}

/** 从候选入口里挑第一个存在的服务入口文件 */
export function pickSignerEntry(candidates: readonly string[]): string | null {
  return candidates.find((candidate) => runnable(candidate)) ?? null;
}

/** 环境变量 MINGDRAMA_SDK_SIGNER：外部签名服务入口文件路径；写成 off 即停用本线路 */
export function findSignerEntry(): string | null {
  const configured = process.env.MINGDRAMA_SDK_SIGNER?.trim();
  if (configured === "off") return null;
  if (configured) {
    const entry = path.resolve(configured);
    // 明确指定的入口不存在时要说出来，否则线路悄悄停用、无从排查
    if (!runnable(entry)) {
      console.error(`[sdk-signer] MINGDRAMA_SDK_SIGNER 指向的入口文件不存在或不可读：${entry}`);
      return null;
    }
    return entry;
  }
  const cwd = process.cwd();
  return pickSignerEntry([
    path.resolve(cwd, "sdk-signer/dist/service.mjs"), // Docker 挂载目录 /app/sdk-signer 或本地目录
    path.resolve(cwd, "../../sdk-signer/dist/service.mjs"), // 本机直接跑 .next/standalone
  ]);
}

/** 服务进程的缓存目录（签名库、配置、匿名设备身份）。取真实路径：服务端拒绝带符号链接的目录 */
function signerCacheDir(): string {
  const dataDir = getDataDir();
  mkdirSync(dataDir, { recursive: true });
  const cache = path.join(realpathSync(dataDir), "sdk-signer");
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  return cache;
}

export class SignerClient implements SdkClient {
  private child: ChildLike | null = null;
  private childFresh = false;
  /** 每个子进程实例的退出/主动终止状态（独立隔离，防止替换竞态） */
  private readonly childStates = new WeakMap<ChildLike, { exited: boolean; killed: boolean }>();
  private nextId = 1;
  private readonly waiting = new Map<
    number,
    { child: ChildLike; resolve: (reply: Reply) => void; reject: (error: Error) => void }
  >();
  private stderrTail = "";
  private chain: Promise<unknown> = Promise.resolve();
  private failStreak = 0;
  private openUntil = 0;
  private degradedUntil = 0;
  private lastError: string | null = null;
  private lastErrorAt: number | null = null;
  private readonly models = new TtlCache<SdkVideo>(MODEL_TTL_MS, MODEL_CAPACITY);
  private readonly episodeLists = new TtlCache<string[]>(EPISODE_LIST_TTL_MS, EPISODE_LIST_CAPACITY);

  constructor(
    private readonly entry: string,
    private readonly cacheDir: string,
    private readonly spawnChild: (entry: string, cacheDir: string, idleMs: number) => ChildLike = defaultSpawn,
    private readonly idleMs: number = resolveServiceIdleMs(),
  ) {
    process.once("exit", () => this.child?.kill());
  }

  isDegraded(): boolean {
    const now = Date.now();
    return now < this.openUntil || now < this.degradedUntil;
  }

  status(): SdkSignerStatus {
    const now = Date.now();
    const cooldownRemainingMs = Math.max(0, this.openUntil - now);
    const state: SdkSignerStatus["state"] =
      cooldownRemainingMs > 0
        ? "cooldown"
        : now < this.degradedUntil
          ? "degraded"
          : this.child !== null
            ? "ready"
            : "idle";
    let cacheDirReady = false;
    try {
      cacheDirReady = existsSync(this.cacheDir) && readdirSync(this.cacheDir).some((f) => !f.startsWith("."));
    } catch {
      cacheDirReady = false;
    }
    return {
      configured: true,
      enabled: true,
      running: this.child !== null,
      state,
      cooldownRemainingMs,
      failStreak: this.failStreak,
      lastError: this.lastError,
      lastErrorAt: this.lastErrorAt,
      idleMs: this.idleMs,
      cacheDirReady,
    };
  }

  /** 结束服务进程（下次请求会重新拉起） */
  stop(): void {
    if (this.child) this.end(this.child);
  }

  /**
   * 结束服务进程：先礼后兵。先发终止信号让它自己收尾；它可能正卡在一段很长的模拟执行里，收不到信号，
   * 过了宽限期还没退就强杀。之后下次请求会重新拉起。
   */
  private end(child: ChildLike): void {
    const state = this.childStates.get(child);
    if (state) state.killed = true;
    // 立即摘除当前槽位，防止排队中的后续请求继续写进正在终止的旧进程
    if (this.child === child) this.child = null;
    child.kill();
    const force = setTimeout(() => {
      if (!state?.exited) child.kill("SIGKILL");
    }, KILL_GRACE_MS);
    force.unref?.();
  }

  cached(video: string, contentType = "1004"): SdkVideo | undefined {
    return this.models.peek(`${contentType}:${video}`);
  }

  invalidate(video: string, contentType = "1004"): void {
    this.models.delete(`${contentType}:${video}`);
  }

  /** 最近一次失败的说明（服务进程的阶段与错误，或它标准错误里最像原因的那一行） */
  describe(error: unknown): string {
    if (!(error instanceof SdkClientError)) return error instanceof Error ? error.message : String(error);
    const clue = this.clue();
    return clue ? `${error.message}｜${clue}` : error.message;
  }

  /** 服务进程标准错误里最像原因的那一行：优先报错那一行，其次最后一行说明；跳过调用栈与 Node 的版本落款 */
  private clue(): string {
    const lines = this.stderrTail
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !/^at\s/.test(line) && !/^Node\.js v\d/.test(line));
    return lines.find((line) => /^[\w.]*Error\b/.test(line)) ?? lines.at(-1) ?? "";
  }

  resolveMany(videos: readonly string[], contentType = "1004"): Promise<SdkResolveResult> {
    // 一次只跑一个请求：签名库实例与握手状态在服务进程里是串行的
    const work = this.chain.then(() => this.run([...new Set(videos)], contentType));
    this.chain = work.catch(() => {});
    return work;
  }

  episodeVids(seriesId: string): Promise<string[]> {
    const hit = this.episodeLists.peek(seriesId);
    if (hit) return Promise.resolve([...hit]);
    const work = this.chain.then(async () => {
      const cached = this.episodeLists.peek(seriesId);
      if (cached) return [...cached];
      const reply = await this.exchange({ series: seriesId });
      const vids = reply.vids;
      if (!Array.isArray(vids) || !vids.length || vids.some((vid) => typeof vid !== "string" || !/^\d{7,24}$/.test(vid))) {
        throw new SdkClientError("SDK_BAD_RESPONSE", "分集表不是一串分集编号");
      }
      const list = [...vids] as string[];
      this.episodeLists.set(seriesId, list);
      return [...list];
    });
    this.chain = work.catch(() => {});
    return work;
  }

  private async run(videos: string[], contentType: string): Promise<SdkResolveResult> {
    const found = new Map<string, SdkVideo>();
    const misses: string[] = [];
    for (const video of videos) {
      const hit = this.models.peek(`${contentType}:${video}`);
      if (hit) found.set(video, hit);
      else misses.push(video);
    }
    let userAgent = "";
    for (let at = 0; at < misses.length; at += SDK_BATCH) {
      const batch = misses.slice(at, at + SDK_BATCH);
      const reply = await this.exchange({ videos: batch, contentType });
      userAgent = reply.userAgent ?? userAgent;
      for (const video of batch) {
        const model = reply.models?.[video];
        if (!model || typeof model !== "object") continue;
        const keys = reply.contentKeys?.[video];
        const item: SdkVideo = {
          video,
          model: model as Record<string, unknown>,
          contentKeys: Array.isArray(keys) ? keys.map(String) : [],
        };
        this.models.set(`${contentType}:${video}`, item);
        found.set(video, item);
      }
    }
    return { videos: found, userAgent };
  }

  private async exchange(request: Record<string, unknown>): Promise<Reply> {
    if (Date.now() < this.openUntil) throw new SdkClientError("SDK_COOLDOWN");
    const child = this.ensureChild();
    const id = this.nextId++;
    const generous = this.childFresh;
    this.childFresh = false;
    try {
      const reply = await this.ask(child, id, request, generous ? FIRST_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
      if (reply.ok !== true) throw new SdkClientError("SDK_REJECTED", `${reply.stage ?? "?"}: ${reply.error ?? "未知错误"}`);
      this.failStreak = 0;
      this.degradedUntil = 0;
      this.lastError = null;
      this.lastErrorAt = null;
      return reply;
    } catch (error) {
      const now = Date.now();
      this.lastError = this.describe(error);
      this.lastErrorAt = now;
      this.degradedUntil = Math.max(this.degradedUntil, now + COOLDOWN_MS);
      if (++this.failStreak >= BREAK_AFTER) {
        // 连续失败：多半是服务或上游整体不可用，冷却一分钟不再空等
        this.openUntil = now + COOLDOWN_MS;
        this.failStreak = 0;
      }
      throw error;
    }
  }

  private ensureChild(): ChildLike {
    if (this.child) return this.child;
    const child = this.spawnChild(this.entry, this.cacheDir, this.idleMs);
    const state = { exited: false, killed: false };
    this.childStates.set(child, state);
    this.child = child;
    this.childFresh = true;
    this.stderrTail = "";
    // 局部半行缓冲：防止旧进程残余输出污染后续新拉起的子进程
    let stdoutRemainder = "";
    child.stdin.on?.("error", () => {});
    child.stdout.on("data", (chunk: Buffer) => {
      if (this.child !== child) return;
      stdoutRemainder = this.onStdout(child, stdoutRemainder, chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (this.child !== child && state.killed) return;
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-STDERR_TAIL);
    });
    child.on("exit", (code) => {
      state.exited = true;
      if (this.child === child) this.child = null;
      const pending: Array<{ resolve: (reply: Reply) => void; reject: (error: Error) => void }> = [];
      for (const [id, waiter] of this.waiting.entries()) {
        if (waiter.child === child) {
          this.waiting.delete(id);
          pending.push(waiter);
        }
      }
      // 不是我们杀的、也不是它自己正常收尾：多半一启动就退出了。把它最后的话写进服务器日志，否则只在接口的失败原因里留一句
      if (code !== 0 && !state.killed) {
        console.error(
          `[sdk-signer] 服务进程异常退出（退出码 ${code ?? "未知"}），${pending.length} 个等待中的请求已失败。它的最后输出：\n${this.stderrTail.trim() || "(没有输出)"}`,
        );
      }
      for (const waiter of pending) waiter.reject(new SdkClientError("SDK_EXITED"));
    });
    return child;
  }

  private onStdout(child: ChildLike, remainder: string, chunk: Buffer): string {
    const merged = remainder + chunk.toString("utf8");
    // 末尾可能是半行，留到下次
    const lines = merged.split("\n");
    const nextRemainder = lines.pop() ?? "";
    for (const line of lines) {
      const text = line.trim();
      if (!text) continue;
      let reply: Reply;
      try {
        reply = JSON.parse(text) as Reply;
      } catch {
        continue;
      }
      const id: number | undefined = reply.id;
      const pending = typeof id === "number" ? this.waiting.get(id) : undefined;
      if (id === undefined || !pending || pending.child !== child) continue;
      this.waiting.delete(id);
      pending.resolve(reply);
    }
    return nextRemainder;
  }

  private ask(child: ChildLike, id: number, request: Record<string, unknown>, timeoutMs: number): Promise<Reply> {
    return new Promise<Reply>((resolve, reject) => {
      if (this.childStates.get(child)?.exited) {
        reject(new SdkClientError("SDK_EXITED"));
        return;
      }
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        // 卡死的服务进程直接换掉：结束它之后，下一个请求会重新拉起
        this.end(child);
        reject(new SdkClientError("SDK_TIMEOUT"));
      }, timeoutMs);
      this.waiting.set(id, {
        child,
        resolve: (reply) => {
          clearTimeout(timer);
          resolve(reply);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        child.stdin.write(`${JSON.stringify({ id, ...request })}\n`);
      } catch {
        this.waiting.delete(id);
        clearTimeout(timer);
        reject(new SdkClientError("SDK_EXITED"));
      }
    });
  }
}

function defaultSpawn(entry: string, cacheDir: string, idleMs: number): ChildLike {
  const child = spawn(process.execPath, [entry, "--cache", cacheDir, "--idle-ms", String(idleMs)], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...buildSpawnEnv() },
  });
  child.stdin?.on("error", () => {});
  return {
    stdin: child.stdin!,
    stdout: child.stdout!,
    stderr: child.stderr!,
    on: (event, listener) => child.on(event, listener),
    kill: (signal) => child.kill(signal),
  };
}

const g = globalThis as unknown as { __mingdramaSdkClient?: SdkClient | null };

/**
 * 取线路客户端；没有安装签名服务（或固定数据模式）时返回 null，表示线路停用。
 * 进程内只建一次（开发环境热重载也复用同一个子进程）。
 */
export function getSdkClient(): SdkClient | null {
  if (g.__mingdramaSdkClient !== undefined) return g.__mingdramaSdkClient;
  const entry = isFixedData() ? null : findSignerEntry();
  g.__mingdramaSdkClient = entry ? new SignerClient(entry, signerCacheDir()) : null;
  return g.__mingdramaSdkClient;
}

/** 获取外部签名服务的只读运行状态（管理后台诊断用） */
export function getSdkSignerStatus(): SdkSignerStatus {
  const idleMs = resolveServiceIdleMs();
  if (isFixedData()) {
    return {
      configured: false,
      enabled: false,
      running: false,
      state: "disabled",
      cooldownRemainingMs: 0,
      failStreak: 0,
      lastError: null,
      lastErrorAt: null,
      idleMs,
      cacheDirReady: false,
    };
  }
  const client = getSdkClient();
  if (client?.status) return client.status();
  const raw = process.env.MINGDRAMA_SDK_SIGNER?.trim();
  const configured = Boolean(raw && raw !== "off");
  return {
    configured,
    enabled: Boolean(client),
    running: false,
    state: "disabled",
    cooldownRemainingMs: 0,
    failStreak: 0,
    lastError: null,
    lastErrorAt: null,
    idleMs,
    cacheDirReady: false,
  };
}

/** 仅供测试：清掉进程内的单例 */
export function resetSdkClientForTests(): void {
  g.__mingdramaSdkClient = undefined;
}
