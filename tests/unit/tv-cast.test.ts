import { describe, expect, it, vi } from "vitest";
import { createTvCastHub, type TvPlaybackStatus } from "@/lib/tv-cast";

function sampleStatus(overrides: Partial<TvPlaybackStatus> = {}): TvPlaybackStatus {
  return {
    seriesId: "2",
    source: "hongguo",
    title: "重生七零",
    cover: "/cover.jpg",
    ep: 62,
    totalEps: 85,
    updatedEps: 62,
    playing: true,
    positionSec: 15,
    durationSec: 120,
    speed: "1.0×",
    quality: "1080P",
    volume: 1,
    muted: false,
    state: "playing",
    ...overrides,
  };
}

describe("TvCastHub", () => {
  it("registers, renews, renames, and assigns unique 4-digit codes per user", () => {
    let now = 1_000;
    const hub = createTvCastHub({ ttlMs: 45_000, now: () => now });

    const r1 = hub.registerDevice("u1", "tv_living", "客厅电视");
    const r2 = hub.registerDevice("u1", "tv_bedroom", "卧室电视");
    expect(r1.device.code).toMatch(/^\d{4}$/);
    expect(r2.device.code).toMatch(/^\d{4}$/);
    expect(r1.device.code).not.toBe(r2.device.code);
    expect(hub.listDevices("u1")).toHaveLength(2);
    expect(hub.listDevices("u1", r2.device.code).map((d) => d.deviceId)).toEqual(["tv_bedroom"]);

    now += 1_000;
    const r1Again = hub.registerDevice("u1", "tv_living", "主卧大屏");
    expect(r1Again.device.code).toBe(r1.device.code);
    expect(r1Again.device.name).toBe("主卧大屏");
  });

  it("strictly isolates devices and commands across users", () => {
    const hub = createTvCastHub();
    hub.registerDevice("u1", "tv_same", "A 的电视");
    hub.registerDevice("u2", "tv_same", "B 的电视");

    expect(hub.listDevices("u1").map((d) => d.name)).toEqual(["A 的电视"]);
    expect(hub.listDevices("u2").map((d) => d.name)).toEqual(["B 的电视"]);
    expect(hub.sendCommand("u2", "tv_only_u1", { type: "play" })).toBeNull();
    expect(hub.getDevice("u2", "tv_only_u1")).toBeNull();

    hub.registerDevice("u1", "tv_only_u1", "专属电视");
    expect(hub.getDevice("u2", "tv_only_u1")).toBeNull();
    expect(hub.sendCommand("u2", "tv_only_u1", { type: "pause" })).toBeNull();
    expect(hub.updateDevice("u2", "tv_only_u1", { name: "篡改" })).toBeNull();
    expect(hub.removeDevice("u2", "tv_only_u1")).toBe(false);
    expect(hub.getDevice("u1", "tv_only_u1")?.name).toBe("专属电视");
  });

  it("queues commands with incremental ids, caps queue, and notifies SSE subscribers", () => {
    const hub = createTvCastHub({ maxCommandsPerDevice: 3 });
    hub.registerDevice("u1", "tv_1");

    const received: number[] = [];
    const unsubCmd = hub.subscribeCommands("u1", "tv_1", (cmd) => received.push(cmd.id));

    const c1 = hub.sendCommand("u1", "tv_1", {
      type: "load",
      seriesId: "2",
      source: "hongguo",
      ep: 1,
      positionSec: 0,
      quality: "auto",
      speed: "1.0×",
    });
    const c2 = hub.sendCommand("u1", "tv_1", { type: "pause" });
    const c3 = hub.sendCommand("u1", "tv_1", { type: "play" });
    const c4 = hub.sendCommand("u1", "tv_1", { type: "seek", positionSec: 42 });

    expect([c1?.id, c2?.id, c3?.id, c4?.id]).toEqual([1, 2, 3, 4]);
    expect(received).toEqual([1, 2, 3, 4]);
    // 队列上限为 3：仅保留最近 3 条，且 afterId 增量过滤准确
    expect(hub.getCommandsAfter("u1", "tv_1", 0)?.map((c) => c.id)).toEqual([2, 3, 4]);
    expect(hub.getCommandsAfter("u1", "tv_1", 2)?.map((c) => c.id)).toEqual([3, 4]);

    unsubCmd();
    hub.sendCommand("u1", "tv_1", { type: "stop" });
    expect(received).toEqual([1, 2, 3, 4]);
  });

  it("broadcasts status updates and clears stale listeners on unsubscribe", () => {
    const hub = createTvCastHub();
    hub.registerDevice("u1", "tv_1");
    const onStatus = vi.fn();
    const unsub = hub.subscribeStatus("u1", "tv_1", onStatus);

    const st = sampleStatus();
    hub.updateDevice("u1", "tv_1", { status: st });
    expect(onStatus).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenCalledWith(st);

    unsub();
    hub.updateDevice("u1", "tv_1", { status: null });
    expect(onStatus).toHaveBeenCalledTimes(1);
  });

  it("expires idle devices after TTL and evicts oldest beyond per-user limit", () => {
    let now = 10_000;
    const hub = createTvCastHub({ ttlMs: 5_000, maxDevicesPerUser: 2, now: () => now });

    hub.registerDevice("u1", "tv_a", "A");
    now += 100;
    hub.registerDevice("u1", "tv_b", "B");
    now += 100;
    hub.registerDevice("u1", "tv_c", "C");
    // 最多保留 2 台，最旧的 tv_a 被淘汰
    expect(hub.listDevices("u1").map((d) => d.deviceId)).toEqual(["tv_c", "tv_b"]);

    // 续期 tv_b，超过 TTL 后仅剩 tv_b
    now += 3_000;
    expect(hub.touchDevice("u1", "tv_b")).toBe(true);
    now += 3_000;
    expect(hub.listDevices("u1").map((d) => d.deviceId)).toEqual(["tv_b"]);

    // tv_b 再超时则全部清理
    now += 6_000;
    expect(hub.listDevices("u1")).toEqual([]);
  });
});
