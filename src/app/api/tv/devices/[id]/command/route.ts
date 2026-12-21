import { z } from "zod";
import { json, jsonError, parseBody, withAuth } from "@/lib/api";
import { getTvCastHub } from "@/lib/tv-cast";

const commandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("load"),
    seriesId: z.string().min(1).max(128),
    source: z.string().min(1).max(64).default("hongguo"),
    ep: z.coerce.number().int().min(1),
    positionSec: z.coerce.number().min(0).default(0),
    quality: z.string().min(1).max(16).default("auto"),
    speed: z.string().min(1).max(16).default("1.0×"),
    title: z.string().max(200).optional(),
    cover: z.string().max(1000).optional(),
  }),
  z.object({ type: z.literal("play") }),
  z.object({ type: z.literal("pause") }),
  z.object({
    type: z.literal("seek"),
    positionSec: z.coerce.number().min(0),
  }),
  z.object({
    type: z.literal("speed"),
    speed: z.string().min(1).max(16),
  }),
  z.object({
    type: z.literal("quality"),
    quality: z.string().min(1).max(16),
  }),
  z.object({
    type: z.literal("volume"),
    volume: z.coerce.number().min(0).max(1),
    muted: z.boolean().optional(),
  }),
  z.object({ type: z.literal("stop") }),
]);

/** 手机遥控端向指定电视设备下发播放控制命令 */
export const POST = withAuth<{ id: string }>(async ({ req, params, session }) => {
  const parsed = await parseBody(req, commandSchema);
  if (!parsed.ok) return parsed.res;
  const cmd = getTvCastHub().sendCommand(session.user.id, params.id, parsed.data);
  if (!cmd) return jsonError("DEVICE_NOT_FOUND", "电视设备不在线或不存在", 404);
  return json({ command: cmd });
});
