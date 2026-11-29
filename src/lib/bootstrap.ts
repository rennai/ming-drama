import { eq } from "drizzle-orm";
import { getEnv, ensureDataDir } from "./env";
import { getSqlite, getDb } from "./db/client";
import { authApi } from "./db/auth";
import { user } from "./db/auth-schema";
import { systemConfig } from "./db/schema";

/**
 * 首次启动引导（instrumentation.ts 调用，进程内只跑一次）：
 *  1. 建库建表（迁移）
 *  2. 初始化固定超级管理员（仅当该用户名不存在时创建；design.md §2）
 *  3. 写入系统配置默认值
 */

// 引导是幂等的（迁移/配置种子冲突跳过、超管仅缺失才建）；跨模块图各自缓存首次结果
const g = globalThis as unknown as { __mingdramaBootstrapped?: Promise<BootstrapResult> };

export interface BootstrapResult {
  adminCreated: boolean;
  adminUsername: string;
}

/** 固定超管判定：用户名等于部署时配置的 MINGDRAMA_ADMIN_USERNAME 且角色为 admin */
export function isFixedAdminUsername(username: string | null | undefined): boolean {
  return Boolean(username) && username === getEnv().adminUsername;
}

export async function bootstrapOnce(): Promise<BootstrapResult> {
  if (!g.__mingdramaBootstrapped) g.__mingdramaBootstrapped = doBootstrap();
  const res = await g.__mingdramaBootstrapped;
  // 数据文件可能被外部替换（inode 自愈后是新库）——超管缺失则补建
  const { findUserByUsername } = await import("./direct-user");
  if (!findUserByUsername(res.adminUsername).length) {
    g.__mingdramaBootstrapped = doBootstrap();
    return g.__mingdramaBootstrapped;
  }
  return res;
}

async function doBootstrap(): Promise<BootstrapResult> {
  const env = getEnv();
  ensureDataDir();
  getSqlite(); // 建库 + 迁移
  seedDefaultConfig();

  let adminCreated = false;
  const found = await getDb().select().from(user).where(eq(user.username, env.adminUsername));
  if (found.length === 0) {
    if (!env.adminPassword) {
      throw new Error(
        "首次启动需要环境变量 MINGDRAMA_ADMIN_PASSWORD 来初始化超级管理员，请参考 .env.example。",
      );
    }
    const res = await authApi.signUpEmail({
      body: {
        username: env.adminUsername,
        password: env.adminPassword,
        name: "阿明",
        email: `${env.adminUsername}@users.mingdrama.local`,
      },
    });
    if (!res?.user?.id) throw new Error("超级管理员初始化失败：signUpUsername 未返回用户");
    await getDb().update(user).set({ role: "admin" }).where(eq(user.id, res.user.id));
    adminCreated = true;
  } else {
    // 已存在则确保角色为 admin（幂等）
    if (found[0]!.role !== "admin") {
      await getDb().update(user).set({ role: "admin" }).where(eq(user.id, found[0]!.id));
    }
  }
  // 固定数据模式：种子演示用户与超管的演示数据（必须在超管就绪后执行）
  if (env.fixedData) {
    const { seedFixedDemoData } = await import("./fixed-seed");
    await seedFixedDemoData();
  }
  return { adminCreated, adminUsername: env.adminUsername };
}

export const DEFAULT_CONFIG: Record<string, unknown> = {
  // 内置来源开关（红果为核心不可关；design.md §5.11）
  builtin_sources: { xifan: true, hema: true, overseas: false },
  // 自定义源（苹果 CMS）列表
  custom_sources: [],
  // 开放注册默认关闭
  open_registration: false,
  invite_code_required: false,
  // 热搜词（搜索页「热门搜索」展示；原型外观保留，内容由超管配置）
  hotwords: ["逆袭", "闪婚", "重生", "战神", "漫剧", "悬疑", "2026 新剧"],
  // 默认清晰度（design.md §5.11 系统配置）
  default_quality: "auto",
};

export function seedDefaultConfig(): void {
  const db = getDb();
  const now = Date.now();
  for (const [key, value] of Object.entries(DEFAULT_CONFIG)) {
    db.insert(systemConfig)
      .values({ key, value: JSON.stringify(value), updatedAt: now })
      .onConflictDoNothing()
      .run();
  }
}
