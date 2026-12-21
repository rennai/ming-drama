import { z } from "zod";
import { json, parseBody, withAuth } from "@/lib/api";
import { getTvCastHub } from "@/lib/tv-cast";

const registerSchema = z.object({
  deviceId: z.string().regex(/^[a-zA-Z0-9_-]{6,64}$/, "设备 ID 格式不合法"),
  name: z.string().trim().min(1).max(32).optional(),
});

/** 列出当前账号在线电视设备（支持 ?code= 过滤） */
export const GET = withAuth(async ({ req, session }) => {
  const code = req.nextUrl.searchParams.get("code") ?? undefined;
  const devices = getTvCastHub().listDevices(session.user.id, code);
  return json({ devices });
});

/** 注册或续期当前账号下的一台电视接收端 */
export const POST = withAuth(async ({ req, session }) => {
  const parsed = await parseBody(req, registerSchema);
  if (!parsed.ok) return parsed.res;
  const { deviceId, name } = parsed.data;
  const result = getTvCastHub().registerDevice(session.user.id, deviceId, name);
  return json(result);
});
