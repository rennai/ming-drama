import { eq } from "drizzle-orm";
import { getDb } from "./db/client";
import { systemConfig } from "./db/schema";
import { DEFAULT_CONFIG } from "./bootstrap";

/** 系统配置读写（键值 JSON；design.md §6） */

export function getConfig<T>(key: string, fallback: T): T {
  const row = getDb()
    .select()
    .from(systemConfig)
    .where(eq(systemConfig.key, key))
    .all();
  if (!row.length) return (DEFAULT_CONFIG[key] as T) ?? fallback;
  try {
    return JSON.parse(row[0]!.value) as T;
  } catch {
    return fallback;
  }
}

export function setConfig(key: string, value: unknown): void {
  const now = Date.now();
  getDb()
    .insert(systemConfig)
    .values({ key, value: JSON.stringify(value), updatedAt: now })
    .onConflictDoUpdate({
      target: systemConfig.key,
      set: { value: JSON.stringify(value), updatedAt: now },
    })
    .run();
}

export function getAllConfig(): Record<string, unknown> {
  const rows = getDb().select().from(systemConfig).all();
  const out: Record<string, unknown> = { ...DEFAULT_CONFIG };
  for (const r of rows) {
    try {
      out[r.key] = JSON.parse(r.value);
    } catch {
      out[r.key] = r.value;
    }
  }
  return out;
}

export interface BuiltinSources {
  xifan: boolean;
  hema: boolean;
  overseas: boolean;
}

export interface CustomSource {
  id: string;
  name: string;
  /** 苹果 CMS JSON 接口地址 */
  api: string;
  enabled: boolean;
}

export function getConfigSnapshot() {
  return {
    builtinSources: getConfig<BuiltinSources>("builtin_sources", {
      xifan: true,
      hema: true,
      overseas: false,
    }),
    customSources: getConfig<CustomSource[]>("custom_sources", []),
    openRegistration: getConfig<boolean>("open_registration", false),
    inviteCodeRequired: getConfig<boolean>("invite_code_required", false),
    hotwords: getConfig<string[]>("hotwords", []),
    defaultQuality: getConfig<string>("default_quality", "auto"),
  };
}
