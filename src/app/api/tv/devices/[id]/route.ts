import { z } from "zod";
import { json, jsonError, parseBody, withAuth } from "@/lib/api";
import { getTvCastHub } from "@/lib/tv-cast";

const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{6,64}$/;

const statusSchema = z.object({
  seriesId: z.string().max(128),
  source: z.string().max(64),
  title: z.string().max(200),
  cover: z.string().max(1000),
  ep: z.number().int().min(0),
  totalEps: z.number().int().min(0),
  updatedEps: z.number().int().min(0),
  playing: z.boolean(),
  positionSec: z.number().min(0),
  durationSec: z.number().min(0),
  speed: z.string().max(16),
  quality: z.string().max(16),
  volume: z.number().min(0).max(1),
  muted: z.boolean(),
  autoplayMuted: z.boolean().optional(),
  state: z.enum(["idle", "loading", "playing", "paused", "error"]),
  errorMsg: z.string().max(400).optional(),
});

const patchSchema = z.object({
  name: z.string().trim().min(1).max(32).optional(),
  status: statusSchema.nullable().optional(),
});

/** 查询设备状态与增量待执行命令（SSE 断线兜底轮询） */
export const GET = withAuth<{ id: string }>(async ({ req, params, session }) => {
  const hub = getTvCastHub();
  const role = req.nextUrl.searchParams.get("role");
  if (role === "tv") hub.touchDevice(session.user.id, params.id);
  const device = hub.getDevice(session.user.id, params.id);
  if (!device) return jsonError("DEVICE_NOT_FOUND", "电视设备不在线或不存在", 404);
  const afterId = Math.max(0, Number(req.nextUrl.searchParams.get("afterId") ?? 0) || 0);
  const commands = hub.getCommandsAfter(session.user.id, params.id, afterId) ?? [];
  return json({ device, commands });
});

/** TV 端改名 / 心跳与播放状态上报（若服务刚重启则按合法设备 ID 自动补登记） */
export const PATCH = withAuth<{ id: string }>(async ({ req, params, session }) => {
  const parsed = await parseBody(req, patchSchema);
  if (!parsed.ok) return parsed.res;
  const hub = getTvCastHub();
  if (!hub.getDevice(session.user.id, params.id)) {
    if (!DEVICE_ID_RE.test(params.id) || (parsed.data.name === undefined && parsed.data.status === undefined)) {
      return jsonError("DEVICE_NOT_FOUND", "电视设备不在线或不存在", 404);
    }
    hub.registerDevice(session.user.id, params.id, parsed.data.name);
  }
  const device = hub.updateDevice(session.user.id, params.id, parsed.data);
  if (!device) return jsonError("DEVICE_NOT_FOUND", "电视设备不在线或不存在", 404);
  return json({ device });
});

/** 电视接收端主动下线 */
export const DELETE = withAuth<{ id: string }>(async ({ params, session }) => {
  getTvCastHub().removeDevice(session.user.id, params.id);
  return json({ ok: true });
});
