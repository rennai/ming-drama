import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { admin, username } from "better-auth/plugins";
import argon2 from "argon2";
import { eq } from "drizzle-orm";
import { env } from "../env";
import { getDb, type AppDatabase } from "./client";
import type * as authSchemaType from "./auth-schema";
import * as authSchema from "./auth-schema";
import { user } from "./auth-schema";
import * as appSchema from "./schema";

/**
 * 认证核心：Better Auth（用户/会话/账号表 + admin 插件 + username 插件 + argon2）。
 * 对外登录入口由本站 /api/auth/* 包装路由承担（限速与锁定在包装层实现）。
 * 惰性初始化：构建期只收集路由元数据，不读环境、不开库。
 */

// 运行时实例类型不做强类型（api 面经 AuthLike 手写约束）
type AuthInstance = { api: unknown } & Record<string, unknown>;

let _auth: AuthInstance | null = null;

function getAuth(): AuthInstance {
  if (!_auth) {
    // drizzle 适配器同样惰性：首次真实访问时才建库
    const lazyDb = new Proxy({} as AppDatabase, {
      get(_t, prop) {
        const real = getDb() as unknown as Record<string | symbol, unknown>;
        const v = real[prop];
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(real) : v;
      },
    });
    _auth = betterAuth({
      database: drizzleAdapter(lazyDb, {
        provider: "sqlite",
        schema: { ...authSchema, ...appSchema },
      }),
      secret: env.authSecret,
      baseURL: env.baseUrl,
      emailAndPassword: {
        enabled: true,
        minPasswordLength: 8,
        requireEmailVerification: false,
        autoSignIn: false,
        // 密码哈希强制 argon2id（design.md §6：密码 argon2 哈希；Better Auth 默认 scrypt，显式替换）
        password: {
          hash: (password: string) => argon2.hash(password, { type: argon2.argon2id }),
          verify: ({ hash, password }: { hash: string; password: string }) =>
            argon2.verify(hash, password),
        },
      },
      session: {
        expiresIn: 60 * 60 * 24 * 30, // 30 天
        refreshAge: 60 * 60 * 24, // 每 24 小时滚动续期
        storeSessionInDatabase: true,
      },
      advanced: {
        cookiePrefix: "mingdrama",
        useSecureCookies: false, // 自托管 HTTPS 由反代终结；本站按配置的 BASE_URL 协议决定
        defaultCookieAttributes: {
          sameSite: "lax",
          path: "/",
        },
      },
      plugins: [
        admin({ adminUserIds: [] }),
        username({
          minUsernameLength: 2,
          maxUsernameLength: 32,
          usernameValidator: (u) => /^[a-zA-Z0-9_-]+$/.test(u),
        }),
      ],
      user: {
        additionalFields: {
          // 最近登录时间（用户管理展示用；会话创建时回写）
          lastLoginAt: { type: "date", required: false, input: false },
        },
      },
      databaseHooks: {
        session: {
          create: {
            after: async (s) => {
              await getDb().update(user).set({ lastLoginAt: s.createdAt }).where(eq(user.id, s.userId));
            },
          },
        },
      },
    });
  }
  return _auth;
}

export const auth = new Proxy({} as AuthInstance, {
  get(_t, prop) {
    const a = getAuth() as unknown as Record<string | symbol, unknown>;
    const v = a[prop];
    return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(a) : v;
  },
});

export type Session = {
  user: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    image?: string | null;
    role?: string | null;
    banned?: boolean | null;
    banReason?: string | null;
    banExpires?: Date | null;
    username?: string | null;
    displayUsername?: string | null;
    lastLoginAt?: Date | null;
    createdAt: Date;
    updatedAt: Date;
  };
  session: {
    id: string;
    userId: string;
    token: string;
    expiresAt: Date;
    ipAddress?: string | null;
    userAgent?: string | null;
    createdAt: Date;
    updatedAt: Date;
    impersonatedBy?: string | null;
  };
};

/** 本站实际使用的 Better Auth 服务端 API 面（运行时由插件提供，类型手写以保持严格） */
export interface AuthLike {
  api: {
    getSession(o: { headers: Headers }): Promise<Session | null>;
    signInUsername(o: {
      body: { username: string; password: string };
      headers: Headers;
      asResponse: true;
    }): Promise<Response>;
    signOut(o: { headers: Headers; asResponse: true }): Promise<Response>;
    signUpEmail(o: {
      body: { username: string; password: string; name: string; email: string };
      headers?: Headers;
    }): Promise<{ user: { id: string; name: string; email: string } } | null>;
    updateUser(o: { body: { name?: string }; headers: Headers }): Promise<{ status: boolean }>;
    changePassword(o: {
      body: { currentPassword: string; newPassword: string; revokeOtherSessions?: boolean };
      headers: Headers;
    }): Promise<{ user?: { id: string } }>;
    listUsers(o: {
      query: { limit?: number; searchValue?: string; searchField?: "name" | "email" };
      headers: Headers;
    }): Promise<{
      users: {
        id: string;
        name: string;
        email: string;
        role?: string | null;
        banned?: boolean | null;
        banReason?: string | null;
        username?: string | null;
        lastLoginAt?: Date | null;
        createdAt: Date;
      }[];
    }>;
    createUser(o: {
      body: { email: string; name: string; password: string; role: "user" | "admin" };
      headers?: Headers;
    }): Promise<{ user: { id: string; name: string } }>;
    adminUpdateUser(o: {
      body: { userId: string; data: { name?: string } };
      headers: Headers;
    }): Promise<{ user?: { id: string } }>;
    setUserPassword(o: {
      body: { userId: string; newPassword: string };
      headers: Headers;
    }): Promise<{ status: boolean }>;
    banUser(o: { body: { userId: string; banReason?: string }; headers: Headers }): Promise<{ user?: { id: string } }>;
    unbanUser(o: { body: { userId: string }; headers: Headers }): Promise<{ user?: { id: string } }>;
    revokeUserSessions(o: { body: { userId: string }; headers: Headers }): Promise<{ success: boolean }>;
    removeUser(o: { body: { userId: string }; headers?: Headers }): Promise<{ success: boolean }>;
  };
}

export const authApi = new Proxy({} as AuthLike["api"], {
  get(_t, prop) {
    const api = (getAuth() as unknown as Record<string | symbol, unknown>)["api"] as unknown as Record<
      string | symbol,
      unknown
    >;
    const v = api[prop];
    return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(api) : v;
  },
});
export type { authSchemaType };
