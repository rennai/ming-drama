import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { authApi } from "@/lib/db/auth";
import { json, jsonError } from "@/lib/api";
import { getDb } from "@/lib/db/client";
import { session } from "@/lib/db/auth-schema";

/** 登出所有设备：撤销当前用户全部会话（design.md §5.1） */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const current = await authApi.getSession({ headers: req.headers });
  if (!current?.user) return jsonError("UNAUTHORIZED", "未登录或会话已过期", 401);
  getDb().delete(session).where(eq(session.userId, current.user.id)).run();
  const res = await authApi.signOut({ headers: req.headers, asResponse: true });
  const out = json({ ok: true });
  for (const c of res.headers.getSetCookie()) out.headers.append("set-cookie", c);
  return out;
}
