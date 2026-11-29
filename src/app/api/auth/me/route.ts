import { NextRequest, NextResponse } from "next/server";
import { authApi } from "@/lib/db/auth";
import { json, jsonError } from "@/lib/api";

/** 当前会话信息（页面端引导用；未登录 401） */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const result = await authApi.getSession({ headers: req.headers });
  if (!result?.user || result.user.banned) {
    return jsonError("UNAUTHORIZED", "未登录或会话已过期", 401);
  }
  return json({
    user: {
      id: result.user.id,
      name: result.user.name,
      username: result.user.username,
      role: result.user.role ?? "user",
    },
    session: { expiresAt: result.session.expiresAt },
  });
}
