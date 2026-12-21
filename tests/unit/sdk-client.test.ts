import { PassThrough } from "node:stream";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildSpawnEnv,
  pickSignerEntry,
  resetSdkClientForTests,
  resolveServiceIdleMs,
  SdkClientError,
  SignerClient,
  type ChildLike,
} from "@/lib/source/hongguo/sdk-client";

/**
 * 签名库线路的客户端（行为规格 docs/source-spec.md §12.10「主应用侧策略」）。
 * 用一根假的子进程管道钉住行协议、排队、缓存、超时与熔断；不联网、不拉起真实服务。
 */

/** 假的服务进程：记录收到的请求行，测试里手动写回响应 */
function fakeChild() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const exitListeners: Array<(code: number | null, signal: string | null) => void> = [];
  const kill = vi.fn(() => true);
  const child: ChildLike = {
    stdin,
    stdout,
    stderr,
    on: (event, listener) => {
      if (event === "exit") exitListeners.push(listener);
      return child;
    },
    kill,
  };
  const received: Array<Record<string, unknown>> = [];
  stdin.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString().split("\n").filter(Boolean)) received.push(JSON.parse(line));
  });
  return {
    child,
    received,
    reply: (value: Record<string, unknown>) => stdout.write(`${JSON.stringify(value)}\n`),
    /** 分片写标准输出 */
    write: (chunk: string) => stdout.write(chunk),
    log: (line: string) => stderr.write(`${line}\n`),
    exit: (code: number | null) => exitListeners.forEach((listener) => listener(code, null)),
    killed: kill,
  };
}

const batchReply = (id: number, ids: string[]) => ({
  id,
  ok: true,
  userAgent: "ua",
  models: Object.fromEntries(ids.map((v) => [v, { video_list: [] }])),
  contentKeys: Object.fromEntries(ids.map((v) => [v, []])),
});

let spawned: ReturnType<typeof fakeChild>[];
let client: SignerClient;
let serverLog: ReturnType<typeof vi.spyOn>;
/** 每个客户端都会挂一个「进程退出时杀掉服务进程」的监听；记下用例前的名单，用例后把新加的摘掉 */
let exitListenersBefore = new Set<unknown>();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  exitListenersBefore = new Set(process.listeners("exit"));
  // 服务进程异常退出时会写服务器日志：测试里截下来当断言用
  serverLog = vi.spyOn(console, "error").mockImplementation(() => {});
  spawned = [];
  client = new SignerClient("/entry.mjs", "/cache", () => {
    const fake = fakeChild();
    spawned.push(fake);
    return fake.child;
  });
});
afterEach(() => {
  serverLog.mockRestore();
  vi.useRealTimers();
  resetSdkClientForTests();
  for (const listener of process.listeners("exit")) {
    if (!exitListenersBefore.has(listener)) process.removeListener("exit", listener as () => void);
  }
});

describe("入口查找", () => {
  it("跳过不存在的路径和目录，返回第一个存在的常规入口文件", () => {
    const dir = mkdtempSync(join(tmpdir(), "mingdrama-signer-"));
    try {
      const folder = join(dir, "just-a-dir");
      const whole = join(dir, "whole");
      mkdirSync(folder, { recursive: true });
      mkdirSync(join(whole, "dist"), { recursive: true });
      const validEntry = join(whole, "dist", "service.mjs");
      writeFileSync(validEntry, "");

      expect(pickSignerEntry([folder])).toBeNull();
      expect(pickSignerEntry([join(dir, "missing", "service.mjs"), folder, validEntry])).toBe(validEntry);
      expect(pickSignerEntry([])).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("行协议与缓存", () => {
  it("按批发送请求，按 id 对上响应；同一条目再次请求只读缓存", async () => {
    const first = client.resolveMany(["11", "12"]);
    await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(1));
    expect(spawned[0]!.received[0]).toEqual({ id: 1, videos: ["11", "12"], contentType: "1004" });
    spawned[0]!.reply(batchReply(1, ["11", "12"]));
    expect([...(await first).videos.keys()]).toEqual(["11", "12"]);
    expect(client.cached("11")?.video).toBe("11");

    const second = client.resolveMany(["12", "13"]);
    await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(2));
    expect(spawned[0]!.received[1]).toEqual({ id: 2, videos: ["13"], contentType: "1004" }); // 12 走缓存
    spawned[0]!.reply(batchReply(2, ["13"]));
    expect([...(await second).videos.keys()]).toEqual(["12", "13"]);

    client.invalidate("11");
    expect(client.cached("11")).toBeUndefined();
    expect(client.cached("12")?.video).toBe("12");
    const third = client.resolveMany(["11", "12"]);
    await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(3));
    expect(spawned[0]!.received[2]).toEqual({ id: 3, videos: ["11"], contentType: "1004" });
    spawned[0]!.reply(batchReply(3, ["11"]));
    expect([...(await third).videos.keys()]).toEqual(["12", "11"]);
  });

  it("超过 8 个分集分成多批", async () => {
    const ids = Array.from({ length: 10 }, (_, i) => String(601 + i));
    const work = client.resolveMany(ids);
    await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(1));
    spawned[0]!.reply(batchReply(1, ids.slice(0, 8)));
    await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(2));
    expect(spawned[0]!.received[1]).toMatchObject({ id: 2, videos: ids.slice(8) });
    spawned[0]!.reply(batchReply(2, ids.slice(8)));
    expect((await work).videos.size).toBe(10);
  });

  it("请求排队串行：上一个没回来前不发下一个", async () => {
    const a = client.resolveMany(["1"]);
    const b = client.resolveMany(["2"]);
    await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(1));
    spawned[0]!.reply(batchReply(1, ["1"]));
    await a;
    await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(2));
    spawned[0]!.reply(batchReply(2, ["2"]));
    await b;
  });

  it("取分集表：请求里带剧号；响应必须是一串纯数字编号；结果进缓存，再要时不发请求", async () => {
    const sid = "7705824595416190014";
    const vids = ["7705826165692304409", "7705826348597529625"];
    const work = client.episodeVids(sid);
    await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(1));
    expect(spawned[0]!.received[0]).toEqual({ id: 1, series: sid });
    spawned[0]!.reply({ id: 1, ok: true, vids });
    expect(await work).toEqual(vids);

    expect(await client.episodeVids(sid)).toEqual(vids);
    expect(spawned[0]!.received).toHaveLength(1);
  });

  it("并发请求同一剧号的分集表时只向子进程发一次 IPC 请求", async () => {
    const sid = "7705824595416190099";
    const vids = ["7705826165692304409", "7705826348597529625"];
    const a = client.episodeVids(sid);
    const b = client.episodeVids(sid);
    await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(1));
    spawned[0]!.reply({ id: 1, ok: true, vids });
    expect(await a).toEqual(vids);
    expect(await b).toEqual(vids);
    expect(spawned[0]!.received).toHaveLength(1);
  });

  it("取分集表：响应不是一串纯数字编号时按坏响应处理，不进缓存；服务报失败时带出阶段与原因", async () => {
    const bad = client.episodeVids("77000001");
    await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(1));
    spawned[0]!.reply({ id: 1, ok: true, vids: ["v1_notANumber"] });
    await expect(bad).rejects.toMatchObject({ code: "SDK_BAD_RESPONSE" });

    const again = client.episodeVids("77000001");
    await vi.waitFor(() => expect(spawned[0]!.received).toHaveLength(2));
    spawned[0]!.reply({ id: 2, ok: false, stage: "detail-send", error: "SessionError: detail-rejected" });
    await expect(again).rejects.toMatchObject({ code: "SDK_REJECTED" });
    expect(client.describe(await again.catch((error: unknown) => error))).toContain("detail-rejected");
  });
});

describe("失败处理", () => {
  it("服务报失败时带出阶段与原因抛错，结果不进缓存", async () => {
    const work = client.resolveMany(["6"]);
    const rejection = expect(work).rejects.toThrow(new SdkClientError("SDK_REJECTED", "playback-send: SessionError: boom"));
    await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(1));
    spawned[0]!.reply({ id: 1, ok: false, stage: "playback-send", error: "SessionError: boom" });
    await rejection;
    expect(client.cached("6")).toBeUndefined();
    expect(client.describe(new SdkClientError("SDK_REJECTED", "x"))).toBe("SDK_REJECTED: x");
  });

  it("连续 3 次失败后熔断 60 秒：期间不再发请求，到期自动恢复", async () => {
    for (let round = 0; round < 3; round++) {
      const work = client.resolveMany([`6${round}`]);
      const rejection = expect(work).rejects.toThrow(SdkClientError);
      await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(round + 1));
      spawned[0]!.reply({ id: round + 1, ok: false, stage: "s", error: "e" });
      await rejection;
    }
    await expect(client.resolveMany(["66"])).rejects.toThrow(new SdkClientError("SDK_COOLDOWN"));
    expect(spawned[0]!.received).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(60_001);
    const work = client.resolveMany(["66"]);
    await vi.waitFor(() => expect(spawned[0]!.received).toHaveLength(4));
    spawned[0]!.reply(batchReply(4, ["66"]));
    await work;
  });

  it("超时：杀掉卡死的服务进程并报错，下一个请求重新拉起", async () => {
    const work = client.resolveMany(["6"]);
    const rejection = expect(work).rejects.toThrow(new SdkClientError("SDK_TIMEOUT"));
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    // 刚拉起服务的首个请求放宽到 120 秒（要等初始化与握手）
    await vi.advanceTimersByTimeAsync(120_001);
    await rejection;
    expect(spawned[0]!.killed).toHaveBeenCalled();
    spawned[0]!.exit(null);
    expect(serverLog).not.toHaveBeenCalled(); // 是我们杀的，不算异常

    const next = client.resolveMany(["7"]);
    await vi.waitFor(() => expect(spawned).toHaveLength(2));
    // 重新拉起后首个请求同样放宽；这次 45 秒内就该有回音，正常路径不受影响
    await vi.advanceTimersByTimeAsync(1000);
    spawned[1]!.reply(batchReply(2, ["7"]));
    expect((await next).videos.has("7")).toBe(true);
  });

  it("结束服务进程时先礼后兵：先发终止信号，2 秒还没退就强杀；它已经退了就不再强杀", async () => {
    let timedOut = false;
    const work = client.resolveMany(["6"]);
    const rejection = expect(work).rejects
      .toThrow(new SdkClientError("SDK_TIMEOUT"))
      .finally(() => {
        timedOut = true;
      });
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    // 刚拉起服务的首个请求放宽到 120 秒（要等初始化与握手）。把时钟一毫秒一毫秒拨到超时那一刻，
    // 这样「宽限期」从哪一刻算起就是确定的
    await vi.advanceTimersByTimeAsync(119_000);
    for (let step = 0; step < 5_000 && !timedOut; step++) await vi.advanceTimersByTimeAsync(1);
    await rejection;
    // 它卡着不退（比如正卡在一段很长的模拟执行里）：只收到终止信号，还没被强杀
    expect(spawned[0]!.killed.mock.calls).toEqual([[]]);
    await vi.advanceTimersByTimeAsync(1999);
    expect(spawned[0]!.killed.mock.calls).toEqual([[]]);
    await vi.advanceTimersByTimeAsync(1);
    expect(spawned[0]!.killed.mock.calls).toEqual([[], ["SIGKILL"]]);
    spawned[0]!.exit(null);

    // 主应用主动停掉它、它一收到终止信号就退出：不再补强杀
    const second = client.resolveMany(["7"]);
    const exited = expect(second).rejects.toThrow(new SdkClientError("SDK_EXITED"));
    await vi.waitFor(() => expect(spawned).toHaveLength(2));
    client.stop();
    spawned[1]!.exit(null);
    await exited;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(spawned[1]!.killed.mock.calls).toEqual([[]]);
  });

  it("服务进程意外退出：等待中的请求报错，标准错误的末尾留作说明", async () => {
    const work = client.resolveMany(["6"]);
    const rejection = expect(work).rejects.toThrow(new SdkClientError("SDK_EXITED"));
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    spawned[0]!.log("[sdk-signer] digest-1-start");
    spawned[0]!.log("[sdk-signer] 初始化失败: x");
    spawned[0]!.exit(1);
    await rejection;
    expect(client.describe(new SdkClientError("SDK_EXITED"))).toBe("SDK_EXITED｜[sdk-signer] 初始化失败: x");
    expect(serverLog).toHaveBeenCalledWith(expect.stringContaining("服务进程异常退出（退出码 1）"));
    expect(serverLog).toHaveBeenCalledWith(expect.stringContaining("初始化失败: x"));
  });

  it("服务进程崩溃时：失败原因取报错那一行，而不是调用栈或 Node 的版本落款", async () => {
    const work = client.resolveMany(["6"]);
    const rejection = expect(work).rejects.toThrow(new SdkClientError("SDK_EXITED"));
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    const log = spawned[0]!.log;
    log("node:internal/modules/esm/resolve:275");
    log("    at nextResolve (node:internal/modules/esm/resolve:158:18)");
    log("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'external-signer-dep' imported from /app/sdk-signer/dist/service.mjs");
    log("    at __node_internal_captureLdTypeError (node:internal/bootstrap/node:126:1)");
    log("Node.js v24.18.0");
    spawned[0]!.exit(1);
    await rejection;
    expect(client.describe(new SdkClientError("SDK_EXITED"))).toBe(
      "SDK_EXITED｜Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'external-signer-dep' imported from /app/sdk-signer/dist/service.mjs",
    );
  });

  it("半行输出留到下次拼完整；没有对应请求的输出被忽略", async () => {
    const work = client.resolveMany(["6"]);
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    const line = JSON.stringify(batchReply(1, ["6"]));
    spawned[0]!.write(line.slice(0, 20)); // 半行：先不给换行
    spawned[0]!.write(`${line.slice(20)}\n{"ok":true}\n`);
    expect((await work).videos.has("6")).toBe(true);
  });
});

describe("闲置时长配置与健康状态", () => {
  it("resolveServiceIdleMs 解析默认值、合法值、上下限夹紧与非法值回退", () => {
    const prev = process.env.MINGDRAMA_SDK_IDLE_MS;
    try {
      delete process.env.MINGDRAMA_SDK_IDLE_MS;
      expect(resolveServiceIdleMs()).toBe(300_000);
      process.env.MINGDRAMA_SDK_IDLE_MS = "1200000";
      expect(resolveServiceIdleMs()).toBe(1_200_000);
      process.env.MINGDRAMA_SDK_IDLE_MS = "1000";
      expect(resolveServiceIdleMs()).toBe(60_000);
      process.env.MINGDRAMA_SDK_IDLE_MS = "99999999";
      expect(resolveServiceIdleMs()).toBe(3_600_000);
      process.env.MINGDRAMA_SDK_IDLE_MS = "not-a-number";
      expect(resolveServiceIdleMs()).toBe(300_000);
    } finally {
      if (prev === undefined) delete process.env.MINGDRAMA_SDK_IDLE_MS;
      else process.env.MINGDRAMA_SDK_IDLE_MS = prev;
    }
  });

  it("自定义 idleMs 会传入 spawnChild，且 status / isDegraded 随成功、失败与熔断切换", async () => {
    const seenIdle: number[] = [];
    const customClient = new SignerClient(
      "/entry.mjs",
      "/cache",
      (_entry, _cache, idleMs) => {
        seenIdle.push(idleMs);
        const fake = fakeChild();
        spawned.push(fake);
        return fake.child;
      },
      900_000,
    );

    expect(customClient.isDegraded()).toBe(false);
    expect(customClient.status()).toMatchObject({ state: "idle", running: false, idleMs: 900_000 });

    const okWork = customClient.resolveMany(["1"]);
    await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(1));
    expect(seenIdle).toEqual([900_000]);
    spawned[0]!.reply(batchReply(1, ["1"]));
    await okWork;
    expect(customClient.status()).toMatchObject({ state: "ready", running: true, lastError: null });

    const fail1 = customClient.resolveMany(["2"]);
    const rej1 = expect(fail1).rejects.toThrow(SdkClientError);
    await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(2));
    spawned[0]!.reply({ id: 2, ok: false, stage: "playback-send", error: "empty" });
    await rej1;
    expect(customClient.isDegraded()).toBe(true);
    expect(customClient.status()).toMatchObject({
      state: "degraded",
      failStreak: 1,
      lastError: expect.stringContaining("empty"),
    });

    for (let i = 3; i <= 4; i++) {
      const work = customClient.resolveMany([String(i)]);
      const rej = expect(work).rejects.toThrow(SdkClientError);
      await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(i));
      spawned[0]!.reply({ id: i, ok: false, stage: "playback-send", error: "empty" });
      await rej;
    }
    expect(customClient.status().state).toBe("cooldown");
    expect(customClient.status().cooldownRemainingMs).toBeGreaterThan(0);

    await vi.advanceTimersByTimeAsync(60_001);
    const recover = customClient.resolveMany(["5"]);
    await vi.waitFor(() => expect(spawned[0]?.received).toHaveLength(5));
    spawned[0]!.reply(batchReply(5, ["5"]));
    await recover;
    expect(customClient.isDegraded()).toBe(false);
    expect(customClient.status()).toMatchObject({ state: "ready", failStreak: 0, lastError: null });
  });
});

describe("IPC 竞态隔离与子进程堆预算", () => {
  it("超时杀进程后紧随请求立刻拉起新进程，且旧进程半行 stdout 不污染新进程", async () => {
    const first = client.resolveMany(["101"]);
    const rej = expect(first).rejects.toThrow(new SdkClientError("SDK_TIMEOUT"));
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    // 旧进程发出一半 JSON 后卡死超时
    spawned[0]!.write('{"id":1,"ok":true');
    await vi.advanceTimersByTimeAsync(120_001);
    await rej;

    // 紧接着发起新请求：必须拉起新进程 spawned[1]，且不被旧进程残留半行破坏
    const second = client.resolveMany(["102"]);
    await vi.waitFor(() => expect(spawned).toHaveLength(2));
    // 旧进程延迟吐出后半截 JSON 与意外退出也不应影响新进程
    spawned[0]!.write(',"models":{}}\n');
    spawned[0]!.exit(null);

    spawned[1]!.reply(batchReply(2, ["102"]));
    expect((await second).videos.has("102")).toBe(true);
  });

  it("stdin 触发 EPIPE 错误时不崩溃；buildSpawnEnv 注入 --max-old-space-size=192", () => {
    expect(buildSpawnEnv({ PATH: "/usr/bin" }).NODE_OPTIONS).toBe("--max-old-space-size=192");
    expect(buildSpawnEnv({ NODE_OPTIONS: "--trace-warnings" }).NODE_OPTIONS).toBe(
      "--trace-warnings --max-old-space-size=192",
    );
    expect(buildSpawnEnv({ NODE_OPTIONS: "--max-old-space-size=256" }).NODE_OPTIONS).toBe(
      "--max-old-space-size=256",
    );

    // 模拟 child.stdin 在写入/空闲期间触发 error 事件
    const work = client.resolveMany(["201"]);
    return vi.waitFor(() => expect(spawned).toHaveLength(1)).then(async () => {
      expect(() => spawned[0]!.child.stdin && (spawned[0]!.child.stdin as PassThrough).emit("error", new Error("EPIPE"))).not.toThrow();
      spawned[0]!.reply(batchReply(1, ["201"]));
      expect((await work).videos.has("201")).toBe(true);
    });
  });
});
