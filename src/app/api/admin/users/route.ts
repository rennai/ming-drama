import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { jsonError, withAuth } from "@/lib/api";
import { authApi } from "@/lib/db/auth";
import { getDb } from "@/lib/db/client";
import { user } from "@/lib/db/auth-schema";

/** 用户列表/搜索（design.md §5.11 用户管理，仅超管） */
export const GET = withAuth(
  async ({ req }) => {
    const q = (req.nextUrl.searchParams.get("q") ?? "").trim().toLowerCase();
    // listUsers 仅支持按 name/email 搜索；用户名检索取全量后在应用层过滤
    const res = await authApi.listUsers({
      query: { limit: 500 },
      headers: req.headers,
    });
    const users = (res?.users ?? [])
      .map((u) => ({
        id: u.id,
        name: u.name,
        username: (u as { username?: string | null }).username ?? null,
        role: u.role ?? "user",
        banned: Boolean(u.banned),
        banReason: u.banReason ?? null,
        lastLoginAt: u.lastLoginAt ? new Date(u.lastLoginAt).toISOString() : null,
        createdAt: u.createdAt,
      }))
      .filter((u) =>
        q
          ? [u.username, u.name, u.id].some((v) => (v ?? "").toLowerCase().includes(q))
          : true,
      );
    return NextResponse.json({ users });
  },
  { admin: true },
);

const createSchema = z.object({
  username: z
    .string()
    .trim()
    .min(2)
    .max(32)
    .regex(/^[a-zA-Z0-9_-]+$/, "用户名仅限字母数字与 - _"),
  name: z.string().trim().min(1).max(40),
  password: z.string().min(8).max(256),
});

/** 新建用户（默认无开放注册，仅超管创建；design.md §2） */
export const POST = withAuth(
  async ({ req }) => {
    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return jsonError("BAD_JSON", "请求体不是合法 JSON", 400);
    }
    const parsed = createSchema.safeParse(raw);
    if (!parsed.success) return jsonError("INVALID_PARAMS", "参数不合法（用户名 2–32 位字母数字，密码至少 8 位）", 400);
    const { username, name, password } = parsed.data;
    const normalized = username.toLowerCase();
    try {
      const res = await authApi.createUser({
        body: {
          email: `${normalized}@users.mingdrama.local`,
          name,
          password,
          role: "user",
        },
        headers: req.headers,
      });
      // username 插件只钩 /sign-up/email；admin createUser 需手动补 username（小写）与 displayUsername
      getDb()
        .update(user)
        .set({ username: normalized, displayUsername: username })
        .where(eq(user.id, res!.user!.id))
        .run();
      return NextResponse.json({
        user: {
          id: res!.user!.id,
          name: res!.user!.name,
          username: normalized,
          displayUsername: username,
          role: "user",
        },
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "创建失败";
      if (msg.toLowerCase().includes("already") || msg.toLowerCase().includes("unique")) {
        return jsonError("USER_EXISTS", "用户名已存在", 409);
      }
      return jsonError("CREATE_FAILED", msg, 500);
    }
  },
  { admin: true },
);
