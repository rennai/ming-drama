import { randomBytes, randomUUID } from "node:crypto";
import argon2 from "argon2";
import { eq } from "drizzle-orm";
import { getDb, getSqlite } from "./db/client";
import { user, account } from "./db/auth-schema";

/**
 * 直接建用户（引导/种子/管理接口共用）：
 * 密码用 argon2id 哈希，字段布局与 Better Auth credential 账号完全一致，
 * 登录校验仍由 Better Auth 读取这些行完成。
 */

export async function createCredentialUser(opts: {
  username: string;
  name: string;
  password: string;
  role?: "user" | "admin";
}): Promise<{ id: string }> {
  const raw = opts.username.trim();
  const normalized = raw.toLowerCase();
  const id = randomBytes(16).toString("hex");
  const now = new Date();
  const hash = await argon2.hash(opts.password, { type: argon2.argon2id });
  const db = getDb();
  getSqlite().transaction(() => {
    db.insert(user)
      .values({
        id,
        name: opts.name,
        email: `${normalized}@users.mingdrama.local`,
        emailVerified: true,
        username: normalized,
        displayUsername: raw,
        role: opts.role ?? "user",
        banned: false,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    db.insert(account)
      .values({
        id: randomUUID(),
        // Better Auth credential 语义：account.accountId = 用户 id
        accountId: id,
        providerId: "credential",
        userId: id,
        password: hash,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  })();
  return { id };
}

/** 按用户名查询（引导/种子用） */
export function findUserByUsername(username: string) {
  return getDb().select().from(user).where(eq(user.username, username.trim().toLowerCase())).all();
}
