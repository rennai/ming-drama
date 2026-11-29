import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, withAuth } from "@/lib/api";
import { authApi } from "@/lib/db/auth";

const bodySchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(8).max(256),
});

/** 修改密码（argon2 校验与重哈希由 Better Auth 处理） */
export const POST = withAuth(async ({ req }) => {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return jsonError("BAD_JSON", "请求体不是合法 JSON", 400);
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return jsonError("INVALID_PARAMS", "新密码至少 8 位", 400);
  try {
    const res = await authApi.changePassword({
      body: {
        currentPassword: parsed.data.currentPassword,
        newPassword: parsed.data.newPassword,
        revokeOtherSessions: false,
      },
      headers: req.headers,
    });
    if (!res?.user) return jsonError("CHANGE_FAILED", "修改失败", 500);
    return NextResponse.json({ ok: true });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.toLowerCase().includes("invalid")) {
      return jsonError("WRONG_PASSWORD", "当前密码不正确", 403);
    }
    return jsonError("CHANGE_FAILED", msg || "修改失败", 500);
  }
});
