import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { jsonError, withAuth } from "@/lib/api";
import { authApi } from "@/lib/db/auth";
import { getDb, getSqlite } from "@/lib/db/client";
import { user } from "@/lib/db/auth-schema";
import {
  downloadHistory,
  favorites,
  playerPrefs,
  searchHistory,
  watchHistory,
} from "@/lib/db/schema";
import { isFixedAdminUsername } from "@/lib/bootstrap";

const patchSchema = z.object({
  action: z.enum(["rename", "reset-password", "enable", "disable"]),
  name: z.string().trim().min(1).max(40).optional(),
  password: z.string().min(8).max(256).optional(),
});

/**
 * 用户管理操作（design.md §5.11）。保护规则：
 *  - 固定超管（部署时配置的用户名）不可禁用/删除；
 *  - 任何人不能禁用/删除当前登录的自己；
 *  - 禁用即所有会话立即失效（ban + revokeUserSessions）。
 */
export const PATCH = withAuth<{ id: string }>(
  async ({ req, params, session }) => {
    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return jsonError("BAD_JSON", "请求体不是合法 JSON", 400);
    }
    const parsed = patchSchema.safeParse(raw);
    if (!parsed.success) return jsonError("INVALID_PARAMS", "参数不合法", 400);
    const { action, name, password } = parsed.data;

    const target = getDb().select().from(user).where(eq(user.id, params.id)).all();
    if (!target.length) return jsonError("USER_NOT_FOUND", "用户不存在", 404);
    const targetUser = target[0]!;

    if (action === "rename") {
      if (!name) return jsonError("INVALID_PARAMS", "缺少昵称", 400);
      await authApi.adminUpdateUser({
        body: { userId: params.id, data: { name } },
        headers: req.headers,
      });
      return NextResponse.json({ ok: true });
    }
    if (action === "reset-password") {
      if (!password) return jsonError("INVALID_PARAMS", "缺少新密码（至少 8 位）", 400);
      await authApi.setUserPassword({
        body: { userId: params.id, newPassword: password },
        headers: req.headers,
      });
      // 重置密码后立即撤销目标用户所有旧会话（若重置非本人，确保旧设备需用新密码重登）
      if (targetUser.id !== session.user.id) {
        await authApi.revokeUserSessions({
          body: { userId: params.id },
          headers: req.headers,
        });
      }
      return NextResponse.json({ ok: true });
    }
    if (action === "disable" || action === "enable") {
      const disabling = action === "disable";
      if (disabling) {
        if (isFixedAdminUsername(targetUser.username)) {
          return jsonError("PROTECTED", "固定超级管理员不可禁用", 403);
        }
        if (targetUser.id === session.user.id) {
          return jsonError("PROTECTED", "不能禁用当前登录的自己", 403);
        }
      }
      if (disabling) {
        await authApi.banUser({
          body: { userId: params.id, banReason: "管理员禁用" },
          headers: req.headers,
        });
        // 禁用即会话失效：显式撤销全部会话（双保险）
        await authApi.revokeUserSessions({
          body: { userId: params.id },
          headers: req.headers,
        });
      } else {
        await authApi.unbanUser({ body: { userId: params.id }, headers: req.headers });
      }
      return NextResponse.json({ ok: true });
    }
    return jsonError("INVALID_PARAMS", "未知操作", 400);
  },
  { admin: true },
);

export const DELETE = withAuth<{ id: string }>(
  async ({ params, session, req }) => {
    const target = getDb().select().from(user).where(eq(user.id, params.id)).all();
    if (!target.length) return jsonError("USER_NOT_FOUND", "用户不存在", 404);
    const targetUser = target[0]!;
    if (isFixedAdminUsername(targetUser.username)) {
      return jsonError("PROTECTED", "固定超级管理员不可删除", 403);
    }
    if (targetUser.id === session.user.id) {
      return jsonError("PROTECTED", "不能删除当前登录的自己", 403);
    }
    // admin 插件的 removeUser 自带会话撤销；headers 用于管理员校验
    await authApi.removeUser({ body: { userId: params.id }, headers: req.headers });
    // 清理该用户的业务表孤儿数据（单事务原子清理）
    const db = getDb();
    getSqlite().transaction(() => {
      db.delete(watchHistory).where(eq(watchHistory.userId, params.id)).run();
      db.delete(favorites).where(eq(favorites.userId, params.id)).run();
      db.delete(playerPrefs).where(eq(playerPrefs.userId, params.id)).run();
      db.delete(searchHistory).where(eq(searchHistory.userId, params.id)).run();
      db.delete(downloadHistory).where(eq(downloadHistory.userId, params.id)).run();
    })();
    return NextResponse.json({ ok: true });
  },
  { admin: true },
);
