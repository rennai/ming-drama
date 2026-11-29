import { NextRequest, NextResponse } from "next/server";
import { authApi } from "@/lib/db/auth";
import { json } from "@/lib/api";

/** 登出当前会话 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const res = await authApi.signOut({ headers: req.headers, asResponse: true });
  const out = json({ ok: true });
  for (const c of res.headers.getSetCookie()) out.headers.append("set-cookie", c);
  return out;
}
