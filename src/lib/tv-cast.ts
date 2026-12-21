/**
 * 云端电视投屏信令中枢（纯内存，零视频流量，按 userId 严格隔离）：
 *  - 维护同账号下在线电视设备（/tv）的注册、保活、配对码与当前播放态；
 *  - 维护手机端下发的遥控命令队列，并支持 SSE 实时推送与增量拉取兜底；
 *  - 通过 globalThis 单例跨 Next.js 热重载与路由模块复用。
 */

export type TvPlaybackState = "idle" | "loading" | "playing" | "paused" | "error";

export interface TvPlaybackStatus {
  seriesId: string;
  source: string;
  title: string;
  cover: string;
  ep: number;
  totalEps: number;
  updatedEps: number;
  playing: boolean;
  positionSec: number;
  durationSec: number;
  speed: string;
  quality: string;
  volume: number;
  muted: boolean;
  autoplayMuted?: boolean;
  state: TvPlaybackState;
  errorMsg?: string;
}

export type TvCommandPayload =
  | {
      type: "load";
      seriesId: string;
      source: string;
      ep: number;
      positionSec: number;
      quality: string;
      speed: string;
      title?: string;
      cover?: string;
    }
  | { type: "play" }
  | { type: "pause" }
  | { type: "seek"; positionSec: number }
  | { type: "speed"; speed: string }
  | { type: "quality"; quality: string }
  | { type: "volume"; volume: number; muted?: boolean }
  | { type: "stop" };

export type TvCommand = TvCommandPayload & {
  id: number;
  ts: number;
};

export interface TvDeviceSummary {
  deviceId: string;
  name: string;
  code: string;
  connectedAt: number;
  lastSeenAt: number;
  status: TvPlaybackStatus | null;
}

interface DeviceEntry {
  userId: string;
  deviceId: string;
  name: string;
  code: string;
  connectedAt: number;
  lastSeenAt: number;
  status: TvPlaybackStatus | null;
  nextCmdId: number;
  commands: TvCommand[];
  cmdListeners: Set<(cmd: TvCommand) => void>;
  statusListeners: Set<(status: TvPlaybackStatus | null) => void>;
}

export interface TvCastHubOptions {
  ttlMs?: number;
  maxDevicesPerUser?: number;
  maxCommandsPerDevice?: number;
  now?: () => number;
}

const DEFAULT_TTL_MS = 45_000;
const DEFAULT_MAX_DEVICES = 10;
const DEFAULT_MAX_COMMANDS = 20;

export function createTvCastHub(opts: TvCastHubOptions = {}) {
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const maxDevicesPerUser = opts.maxDevicesPerUser ?? DEFAULT_MAX_DEVICES;
  const maxCommandsPerDevice = opts.maxCommandsPerDevice ?? DEFAULT_MAX_COMMANDS;
  const nowFn = opts.now ?? (() => Date.now());

  const users = new Map<string, Map<string, DeviceEntry>>();

  const prune = (now: number) => {
    for (const [uid, map] of users) {
      for (const [did, entry] of map) {
        if (now - entry.lastSeenAt > ttlMs) {
          map.delete(did);
        }
      }
      if (map.size === 0) users.delete(uid);
    }
  };

  const toSummary = (entry: DeviceEntry): TvDeviceSummary => ({
    deviceId: entry.deviceId,
    name: entry.name,
    code: entry.code,
    connectedAt: entry.connectedAt,
    lastSeenAt: entry.lastSeenAt,
    status: entry.status,
  });

  const allocateCode = (map: Map<string, DeviceEntry>): string => {
    const used = new Set<string>();
    for (const entry of map.values()) used.add(entry.code);
    for (let i = 0; i < 64; i++) {
      const code = String(1000 + Math.floor(Math.random() * 9000));
      if (!used.has(code)) return code;
    }
    for (let n = 1000; n <= 9999; n++) {
      const code = String(n);
      if (!used.has(code)) return code;
    }
    return String(1000 + (Date.now() % 9000));
  };

  const getEntry = (userId: string, deviceId: string, now: number): DeviceEntry | null => {
    prune(now);
    return users.get(userId)?.get(deviceId) ?? null;
  };

  return {
    registerDevice(
      userId: string,
      deviceId: string,
      name?: string,
    ): { device: TvDeviceSummary; lastCmdId: number } {
      const now = nowFn();
      prune(now);
      let map = users.get(userId);
      if (!map) {
        map = new Map();
        users.set(userId, map);
      }
      const existing = map.get(deviceId);
      if (existing) {
        if (name?.trim()) existing.name = name.trim().slice(0, 32);
        existing.lastSeenAt = now;
        return { device: toSummary(existing), lastCmdId: existing.nextCmdId - 1 };
      }
      while (map.size >= maxDevicesPerUser) {
        let oldestId: string | null = null;
        let oldestTs = Infinity;
        for (const [id, entry] of map) {
          if (entry.lastSeenAt < oldestTs) {
            oldestTs = entry.lastSeenAt;
            oldestId = id;
          }
        }
        if (oldestId) map.delete(oldestId);
        else break;
      }
      const entry: DeviceEntry = {
        userId,
        deviceId,
        name: name?.trim() ? name.trim().slice(0, 32) : "客厅电视",
        code: allocateCode(map),
        connectedAt: now,
        lastSeenAt: now,
        status: null,
        nextCmdId: 1,
        commands: [],
        cmdListeners: new Set(),
        statusListeners: new Set(),
      };
      map.set(deviceId, entry);
      return { device: toSummary(entry), lastCmdId: 0 };
    },

    listDevices(userId: string, codeFilter?: string): TvDeviceSummary[] {
      const now = nowFn();
      prune(now);
      const map = users.get(userId);
      if (!map) return [];
      const filter = codeFilter?.trim();
      const out: TvDeviceSummary[] = [];
      for (const entry of map.values()) {
        if (filter && entry.code !== filter) continue;
        out.push(toSummary(entry));
      }
      return out.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    },

    getDevice(userId: string, deviceId: string): TvDeviceSummary | null {
      const entry = getEntry(userId, deviceId, nowFn());
      return entry ? toSummary(entry) : null;
    },

    getCommandsAfter(userId: string, deviceId: string, afterId: number): TvCommand[] | null {
      const entry = getEntry(userId, deviceId, nowFn());
      if (!entry) return null;
      return entry.commands.filter((c) => c.id > afterId);
    },

    updateDevice(
      userId: string,
      deviceId: string,
      patch: { name?: string; status?: TvPlaybackStatus | null },
    ): TvDeviceSummary | null {
      const now = nowFn();
      const entry = getEntry(userId, deviceId, now);
      if (!entry) return null;
      entry.lastSeenAt = now;
      if (patch.name !== undefined && patch.name.trim()) {
        entry.name = patch.name.trim().slice(0, 32);
      }
      if (patch.status !== undefined) {
        entry.status = patch.status;
        for (const fn of entry.statusListeners) {
          try {
            fn(entry.status);
          } catch {
            /* 忽略失效监听 */
          }
        }
      }
      return toSummary(entry);
    },

    touchDevice(userId: string, deviceId: string): boolean {
      const now = nowFn();
      const entry = getEntry(userId, deviceId, now);
      if (!entry) return false;
      entry.lastSeenAt = now;
      return true;
    },

    sendCommand(userId: string, deviceId: string, payload: TvCommandPayload): TvCommand | null {
      const now = nowFn();
      const entry = getEntry(userId, deviceId, now);
      if (!entry) return null;
      const cmd: TvCommand = {
        ...payload,
        id: entry.nextCmdId++,
        ts: now,
      };
      entry.commands.push(cmd);
      if (entry.commands.length > maxCommandsPerDevice) {
        entry.commands.splice(0, entry.commands.length - maxCommandsPerDevice);
      }
      for (const fn of entry.cmdListeners) {
        try {
          fn(cmd);
        } catch {
          /* 忽略失效监听 */
        }
      }
      return cmd;
    },

    removeDevice(userId: string, deviceId: string): boolean {
      const now = nowFn();
      prune(now);
      const map = users.get(userId);
      if (!map) return false;
      const existed = map.delete(deviceId);
      if (map.size === 0) users.delete(userId);
      return existed;
    },

    subscribeCommands(userId: string, deviceId: string, fn: (cmd: TvCommand) => void): () => void {
      const entry = getEntry(userId, deviceId, nowFn());
      if (!entry) return () => {};
      entry.cmdListeners.add(fn);
      return () => {
        entry.cmdListeners.delete(fn);
      };
    },

    subscribeStatus(
      userId: string,
      deviceId: string,
      fn: (status: TvPlaybackStatus | null) => void,
    ): () => void {
      const entry = getEntry(userId, deviceId, nowFn());
      if (!entry) return () => {};
      entry.statusListeners.add(fn);
      return () => {
        entry.statusListeners.delete(fn);
      };
    },
  };
}

export type TvCastHub = ReturnType<typeof createTvCastHub>;

const g = globalThis as unknown as { __mingdramaTvCastHub?: TvCastHub };

export function getTvCastHub(): TvCastHub {
  if (!g.__mingdramaTvCastHub) {
    g.__mingdramaTvCastHub = createTvCastHub();
  }
  return g.__mingdramaTvCastHub;
}
