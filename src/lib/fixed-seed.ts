import argon2 from "argon2";
import { eq } from "drizzle-orm";
import { getEnv } from "./env";
import { getDb } from "./db/client";
import { user } from "./db/auth-schema";
import {
  watchHistory,
  favorites,
  downloadHistory,
  searchHistory,
  playerPrefs,
} from "./db/schema";
import { FIXED_RELEASE_DATES } from "./source/fixtures";

/**
 * 固定数据模式演示种子（仅 MINGDRAMA_FIXED_DATA=1）：
 * 文字内容取自原型内置演示数据；时间锚点在种子时刻计算，保证相对时间标签与原型一致。
 */

function at(dayOffset: number, h: number, m: number, base = Date.now()): number {
  const d = new Date(base);
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, m, 0, 0);
  return d.getTime();
}

export async function seedFixedDemoData(): Promise<void> {
  const db = getDb();
  const now = Date.now();

  // ---- 演示用户（老爸/老妈/表姐/小舟；固定登录时间锚点与禁用状态） ----
  const demoUsers: {
    username: string;
    name: string;
    lastLoginAt: number;
    banned: boolean;
  }[] = [
    { username: "laopo", name: "老爸", lastLoginAt: at(0, 20, 12), banned: false },
    { username: "laoma", name: "老妈", lastLoginAt: at(0, 19, 40), banned: false },
    { username: "biaojie", name: "表姐", lastLoginAt: new Date("2026-11-18T12:00:00").getTime(), banned: true },
    { username: "xiaozhou", name: "小舟", lastLoginAt: new Date("2026-11-21T12:00:00").getTime(), banned: false },
  ];
  const hash = await argon2.hash("ming-drama-user", { type: argon2.argon2id });
  for (const u of demoUsers) {
    const email = `${u.username}@users.mingdrama.local`;
    const found = await db.select().from(user).where(eq(user.username, u.username));
    if (!found.length) {
      const res = await authSignUp(u.username, email, u.name, hash);
      await db
        .update(user)
        .set({ lastLoginAt: new Date(u.lastLoginAt), banned: u.banned, banReason: u.banned ? "管理员禁用" : null })
        .where(eq(user.id, res));
    } else if (!found[0]!.lastLoginAt) {
      await db
        .update(user)
        .set({ lastLoginAt: new Date(u.lastLoginAt), banned: u.banned, banReason: u.banned ? "管理员禁用" : null })
        .where(eq(user.id, found[0]!.id));
    }
  }
  // 超管的最近登录（今天 21:00）
  const adminName = getEnv().adminUsername;
  const adminRows = await db.select().from(user).where(eq(user.username, adminName));
  if (adminRows[0] && !adminRows[0].lastLoginAt) {
    await db
      .update(user)
      .set({ lastLoginAt: new Date(at(0, 21, 0)) })
      .where(eq(user.id, adminRows[0].id));
  }

  // ---- 超管的演示数据（历史/收藏/下载/搜索历史） ----
  const adminId = adminRows[0]?.id;
  if (adminId) {
    const poster = (n: string) => `/test-assets/posters/${n}`;
    const titles: Record<string, string> = {
      "1": "闪婚厚爱:老公的马甲藏不住了",
      "2": "重生七零:军嫂带娃虐渣去",
      "4": "山神爷爷的便利店",
      "5": "逆天神瞳",
      "9": "巷子口的私房菜",
      "11": "迷雾列车",
      "12": "妈妈的朋友圈",
    };
    const covers: Record<string, string> = {
      "1": poster("p01_shanhun.jpg"),
      "2": poster("p02_chongsheng.jpg"),
      "4": poster("p04_shanshan.jpg"),
      "5": poster("p05_nitian.jpg"),
      "9": poster("p09_sifangcai.jpg"),
      "11": poster("p11_miwu.jpg"),
      "12": poster("p12_mama.jpg"),
    };
    // 观看记录（原型 hist：2/1/5/11/9；时间标签 今天21:40、昨天19:02、3天前、上周、上周）
    const histSeed = [
      { id: "2", ep: 62, pos: 74, dur: 140, red: 3, up: at(0, 21, 40), done: false },
      { id: "1", ep: 41, pos: 52, dur: 130, red: 0, up: at(-1, 19, 2), done: false },
      { id: "5", ep: 88, pos: 101, dur: 130, red: 0, up: at(-3, 12, 0), done: false },
      { id: "11", ep: 20, pos: 30, dur: 125, red: 1, up: at(-10, 12, 0), done: false },
      { id: "9", ep: 48, pos: 0, dur: 0, red: 0, up: at(-11, 12, 0), done: true },
    ];
    for (const h of histSeed) {
      const exists = await db
        .select()
        .from(watchHistory)
        .where(eq(watchHistory.seriesId, h.id));
      if (!exists.length) {
        await db.insert(watchHistory).values({
          userId: adminId,
          seriesId: h.id,
          source: "hongguo",
          title: titles[h.id] ?? "",
          cover: covers[h.id] ?? "",
          totalEps: h.id === "2" ? 85 : h.id === "11" ? 36 : h.id === "5" ? 120 : 80,
          updatedEps: h.id === "2" ? 62 : h.id === "11" ? 20 : h.id === "5" ? 88 : 80,
          lastEp: h.ep,
          positionSec: h.pos,
          durationSec: h.dur,
          done: h.done,
          redDots: h.red,
          updatedAt: h.up,
          createdAt: h.up,
        });
      }
    }
    // 收藏（原型 favs 2/4/9/12；副文案为题材标签，公开日期来自固定数据；时间递增保证列表顺序）
    const favTags: Record<string, string> = {
      "2": "穿越·复仇",
      "4": "漫剧·治愈",
      "9": "美食·治愈",
      "12": "家庭·喜剧",
    };
    const favSeed = ["2", "4", "9", "12"];
    for (let i = 0; i < favSeed.length; i++) {
      const f = favSeed[i]!;
      const exists = await db.select().from(favorites).where(eq(favorites.seriesId, f));
      if (!exists.length) {
        await db.insert(favorites).values({
          userId: adminId,
          seriesId: f,
          source: "hongguo",
          title: titles[f] ?? "",
          cover: covers[f] ?? "",
          publicDate: FIXED_RELEASE_DATES[f] ?? null,
          tags: favTags[f] ?? "",
          createdAt: now + i,
        });
      }
    }
    // 下载记录（原型 dl：今天21:44 成功 / 昨天 失败 / 11-20 成功）
    const dlSeed = [
      { id: "2", ep: 62, ok: true, why: null, t: at(0, 21, 44) },
      { id: "5", ep: 87, ok: false, why: "无可用的未加密流(仅 ByteVC2)", t: at(-1, 12, 0) },
      { id: "2", ep: 61, ok: true, why: null, t: new Date("2026-11-20T12:00:00").getTime() },
    ];
    const dlCount = await db.select().from(downloadHistory).where(eq(downloadHistory.userId, adminId));
    if (!dlCount.length) {
      for (const d of dlSeed) {
        await db.insert(downloadHistory).values({
          userId: adminId,
          seriesId: d.id,
          seriesTitle: titles[d.id] ?? "",
          cover: covers[d.id] ?? "",
          ep: d.ep,
          quality: "1080P",
          fileName: "{剧名}/第{集}集-{标题}",
          status: d.ok ? "started" : "failed",
          reason: d.why,
          createdAt: d.t,
        });
      }
    }
    // 搜索历史（原型：闪婚、漫剧）
    const shCount = await db.select().from(searchHistory).where(eq(searchHistory.userId, adminId));
    if (!shCount.length) {
      await db.insert(searchHistory).values([
        { userId: adminId, keyword: "闪婚", createdAt: at(0, 20, 0) },
        { userId: adminId, keyword: "漫剧", createdAt: at(0, 20, 1) },
      ]);
    }
    // 偏好默认值（留空由 /api/me/prefs 合并系统默认清晰度等缺省项）
    const prefRows = await db.select().from(playerPrefs).where(eq(playerPrefs.userId, adminId));
    if (!prefRows.length) {
      await db.insert(playerPrefs).values({
        userId: adminId,
        prefs: JSON.stringify({}),
        updatedAt: now,
      });
    }
  }
}

async function authSignUp(
  username: string,
  _email: string,
  name: string,
  _hash: string,
): Promise<string> {
  // 直接写库建号（argon2id 与 Better Auth credential 格式一致）
  const { createCredentialUser } = await import("./direct-user");
  const res = await createCredentialUser({
    username,
    name,
    password: "ming-drama-user",
    role: "user",
  });
  return res.id;
}
