import path from "node:path";
import { mkdirSync } from "node:fs";

/**
 * 环境变量解析（唯一入口，惰性求值）。
 * 全部显式命名 MINGDRAMA_*，避免与平台环境变量冲突。
 */
export function isFixedData(): boolean {
  const v = process.env.MINGDRAMA_FIXED_DATA;
  return v === "1" || v === "true" || v === "yes";
}

export function getDataDir(): string {
  return path.resolve(/* turbopackIgnore: true */ process.env.MINGDRAMA_DATA_DIR ?? path.join(/* turbopackIgnore: true */ process.cwd(), "data"));
}

export function getTestAssetsDir(): string | null {
  return process.env.MINGDRAMA_TEST_ASSETS_DIR
    ? path.resolve(/* turbopackIgnore: true */ process.env.MINGDRAMA_TEST_ASSETS_DIR)
    : null;
}

function resolveSecret(fixedData: boolean): string {
  const s = process.env.MINGDRAMA_BETTER_AUTH_SECRET ?? process.env.BETTER_AUTH_SECRET;
  if (s && s.length >= 16) return s;
  // 固定数据模式（自动化测试）允许内置密钥；生产启动缺密钥直接报错，避免弱密钥上线
  if (fixedData) return "mingdrama-fixed-data-default-secret-0123456789";
  throw new Error(
    "缺少环境变量 MINGDRAMA_BETTER_AUTH_SECRET（至少 16 个随机字符）。请参考 .env.example 配置。",
  );
}

export interface AppEnv {
  fixedData: boolean;
  dataDir: string;
  dbFile: string;
  adminUsername: string;
  adminPassword: string;
  authSecret: string;
  baseUrl: string;
  port: number;
}

let cached: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (cached) return cached;
  const fixedData = isFixedData();
  const dataDir = getDataDir();
  cached = {
    fixedData,
    dataDir,
    dbFile: path.join(dataDir, "mingdrama.db"),
    adminUsername: process.env.MINGDRAMA_ADMIN_USERNAME ?? "admin",
    adminPassword: process.env.MINGDRAMA_ADMIN_PASSWORD ?? "",
    authSecret: resolveSecret(fixedData),
    baseUrl: process.env.MINGDRAMA_BASE_URL ?? "http://localhost:3000",
    port: Number(process.env.PORT ?? 3000),
  };
  return cached;
}

export function ensureDataDir(): void {
  mkdirSync(getDataDir(), { recursive: true });
}

// 兼容别名（惰性 getter）
export const env = new Proxy({} as AppEnv, {
  get(_t, prop) {
    return (getEnv() as unknown as Record<string | symbol, unknown>)[prop];
  },
});
