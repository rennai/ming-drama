import {
  sqliteTable,
  text,
  integer,
  uniqueIndex,
  index,
} from "drizzle-orm/sqlite-core";

/** 观看记录：按剧一条（design.md §6） */
export const watchHistory = sqliteTable(
  "watch_history",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: text("user_id").notNull(),
    seriesId: text("series_id").notNull(),
    source: text("source").notNull().default("hongguo"),
    title: text("title").notNull(),
    cover: text("cover").notNull().default(""),
    totalEps: integer("total_eps").notNull().default(0),
    updatedEps: integer("updated_eps").notNull().default(0),
    lastEp: integer("last_ep").notNull().default(1),
    positionSec: integer("position_sec").notNull().default(0),
    durationSec: integer("duration_sec").notNull().default(0),
    done: integer("done", { mode: "boolean" }).notNull().default(false),
    redDots: integer("red_dots").notNull().default(0),
    /** 同剧分组决策：auto（自动分组）| independent（独立显示）| confirmed（确认归组） */
    groupState: text("group_state").notNull().default("auto"),
    groupKey: text("group_key"),
    updatedAt: integer("updated_at").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("watch_history_user_series").on(t.userId, t.seriesId, t.source),
    index("watch_history_user_time").on(t.userId, t.updatedAt),
  ],
);

/** 收藏：剧 + 公开日期 + 小红心集列表 */
export const favorites = sqliteTable(
  "favorites",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: text("user_id").notNull(),
    seriesId: text("series_id").notNull(),
    source: text("source").notNull().default("hongguo"),
    title: text("title").notNull(),
    cover: text("cover").notNull().default(""),
    publicDate: text("public_date"),
    tags: text("tags").notNull().default(""),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("favorites_user_series").on(t.userId, t.seriesId, t.source),
    index("favorites_user_created").on(t.userId, t.createdAt),
    index("favorites_user_date").on(t.userId, t.publicDate),
  ],
);

/** 播放偏好：按用户一行，JSON 打包低频小字段 */
export const playerPrefs = sqliteTable("player_prefs", {
  userId: text("user_id").primaryKey(),
  prefs: text("prefs").notNull().default("{}"),
  updatedAt: integer("updated_at").notNull(),
});

/** 搜索历史 */
export const searchHistory = sqliteTable(
  "search_history",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: text("user_id").notNull(),
    keyword: text("keyword").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("search_history_user_kw").on(t.userId, t.keyword),
    index("search_history_user_time").on(t.userId, t.createdAt),
  ],
);

/** 下载历史：每笔取链/下载发起一条 */
export const downloadHistory = sqliteTable(
  "download_history",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: text("user_id").notNull(),
    seriesId: text("series_id").notNull(),
    source: text("source").notNull().default("hongguo"),
    seriesTitle: text("series_title").notNull(),
    cover: text("cover").notNull().default(""),
    ep: integer("ep").notNull(),
    quality: text("quality").notNull(),
    fileName: text("file_name").notNull().default(""),
    status: text("status").notNull(), // started | failed
    reason: text("reason"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("download_history_user_time").on(t.userId, t.createdAt),
    index("download_history_user_series").on(t.userId, t.seriesId),
  ],
);

/** 系统配置：键值 JSON */
export const systemConfig = sqliteTable("system_config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

/** 开放注册邀请码 */
export const inviteCodes = sqliteTable(
  "invite_codes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    code: text("code").notNull().unique(),
    createdBy: text("created_by").notNull(),
    maxUses: integer("max_uses").notNull().default(1),
    uses: integer("uses").notNull().default(0),
    expiresAt: integer("expires_at"),
    disabled: integer("disabled", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
  },
);
