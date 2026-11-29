import { statSync } from "node:fs";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import path from "node:path";
import { existsSync } from "node:fs";
import { env, ensureDataDir } from "../env";
import * as appSchema from "./schema";
import * as authSchema from "./auth-schema";

/**
 * SQLite 单文件数据库（better-sqlite3 同步 API + Drizzle）。
 * 首次访问时执行迁移；数据目录挂卷持久化（design.md §3）。
 * 仅限 Node runtime 使用；不要从 proxy/Edge 导入本文件。
 * 自愈：外部因素（测试编排等）可能删除/替换库文件——句柄按 inode 校验，失效即重开。
 */

export type AppDatabase = BetterSQLite3Database<typeof appSchema & typeof authSchema>;

interface Handle {
  sqlite: Database.Database;
  /** 缓存的 Drizzle 实例：getDb() 直接复用，不再每请求重建（0003 计划 §2.4） */
  db: AppDatabase;
  ino: number;
}

const g = globalThis as unknown as { __mingdramaSqlite?: Handle };

function findMigrationsFolder(): string {
  const candidates = [
    process.env.MINGDRAMA_DRIZZLE_DIR,
    path.join(process.cwd(), "drizzle"),
    path.join(process.cwd(), "..", "drizzle"),
  ].filter((p): p is string => Boolean(p));
  const folder = candidates.find((p) => existsSync(path.join(p, "meta")));
  if (!folder) {
    throw new Error(
      "找不到 Drizzle 迁移目录（drizzle/meta）。请先运行 pnpm db:generate，或设置 MINGDRAMA_DRIZZLE_DIR。",
    );
  }
  return folder;
}

function openHandle(): Handle {
  ensureDataDir();
  const sqlite = new Database(env.dbFile);
  // 日志模式（0003 计划 §2.4）：默认保持 DELETE（主库文件直写，备份/外部读取简单可靠）；
  // 设置 MINGDRAMA_SQLITE_WAL=1 时启用 WAL + synchronous=NORMAL（写并发收益明显，
  // 但会产生 -wal/-shm 辅助文件——备份时要么连同拷贝、要么先 CHECKPOINT 合并，外部读取需能识别 WAL）
  const useWal = process.env.MINGDRAMA_SQLITE_WAL === "1";
  if (useWal) {
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("synchronous = NORMAL");
  } else {
    sqlite.pragma("journal_mode = DELETE");
    sqlite.pragma("synchronous = FULL");
  }
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  const db = drizzle(sqlite, { schema: { ...appSchema, ...authSchema } }) as AppDatabase;
  migrate(db, { migrationsFolder: findMigrationsFolder() });
  let ino = 0;
  try {
    ino = statSync(env.dbFile).ino;
  } catch {
    /* 打开即存在 */
  }
  // 打开时刚 stat 过：记入节流时间戳，避免首次 getHandle() 立刻又多查一次
  lastInodeCheck = Date.now();
  return { sqlite, db, ino };
}

export function getSqlite(): Database.Database {
  return getHandle().sqlite;
}

/**
 * inode 自愈的 statSync 节流（0003 计划 §2.4）：
 *  - 测试/开发（或固定数据冒烟）环境保留每请求校验——测试编排会删库重建，自愈必须即时；
 *  - 生产环境按最小间隔（5s）节流，省去每请求的同步文件系统 syscall。
 */
const INODE_CHECK_INTERVAL_MS = 5_000;
const alwaysSelfHeal = process.env.NODE_ENV !== "production" || process.env.MINGDRAMA_FIXED_DATA === "1";
let lastInodeCheck = 0;

function inodeCheckDue(): boolean {
  if (alwaysSelfHeal) return true;
  const now = Date.now();
  if (now - lastInodeCheck < INODE_CHECK_INTERVAL_MS) return false;
  lastInodeCheck = now;
  return true;
}

function getHandle(): Handle {
  const cached = g.__mingdramaSqlite;
  if (cached) {
    if (!inodeCheckDue()) return cached;
    // inode 自愈：文件被外部替换时旧句柄指向已删除 inode，重新打开
    try {
      const cur = statSync(env.dbFile);
      if (cur.ino !== cached.ino) {
        try {
          cached.sqlite.close();
        } catch {
          /* 已失效句柄 */
        }
        const fresh = openHandle();
        g.__mingdramaSqlite = fresh;
        return fresh;
      }
      return cached;
    } catch {
      // 文件暂时不存在：沿用旧句柄（后续校验再处理）
      return cached;
    }
  }
  const fresh = openHandle();
  g.__mingdramaSqlite = fresh;
  return fresh;
}

export function getDb(): AppDatabase {
  return getHandle().db;
}

export { appSchema, authSchema };
