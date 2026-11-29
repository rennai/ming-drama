import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, withAuth } from "@/lib/api";
import { authApi } from "@/lib/db/auth";

const bodySchema = z.object({ name: z.string().min(1).max(40) });

/** 修改昵称（design.md §5.1 个人资料） */
export const POST = withAuth(async ({ req }) => {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return jsonError("BAD_JSON", "请求体不是合法 JSON", 400);
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return jsonError("INVALID_PARAMS", "昵称不合法", 400);
  await authApi.updateUser({
    body: { name: parsed.data.name },
    headers: req.headers,
  });
  // updateUser 返回值为状态对象；回读确认
  const sess = await authApi.getSession({ headers: req.headers });
  if (!sess?.user || sess.user.name !== parsed.data.name) {
    return jsonError("UPDATE_FAILED", "修改失败", 500);
  }
  return NextResponse.json({ ok: true, name: sess.user.name });
});
