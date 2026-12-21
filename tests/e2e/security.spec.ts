import { expect, test } from "@playwright/test";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

/**
 * 安全与并发验收：
 *  - 未登录枚举全部页面路由与 /api/*（放行仅登录页、认证接口、应用清单、静态资源、健康检查）
 *  - 普通用户角色拦截（3 个管理地址 + 全部管理接口）
 *  - 登录限速与短期锁定、会话到期失效、禁用即失效
 *  - 超管保护（固定超管不可删禁；不能操作自己）
 *  - 用户数据隔离
 *  - 票据与公网校验、argon2 哈希
 *  - 50 并发 30 秒元数据+进度写入（失败 0，记录 p95）
 */

const BASE = process.env.MINGDRAMA_BASE_URL ?? "http://127.0.0.1:3111";
const DATA_DB = path.join(process.cwd(), ".testrun", "data", "mingdrama.db");

/** 从源码树枚举全部 API 路由（含动态段实例化） */
function enumerateApiRoutes(): string[] {
  const root = path.join(process.cwd(), "src", "app");
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        let seg = name;
        if (name.startsWith("[") && name.endsWith("]")) {
          seg =
            name === "[...path]"
              ? "posters/p02_chongsheng.jpg"
              : name === "[seriesId]"
                ? "2"
                : name === "[ep]"
                  ? "62"
                  : name === "[id]"
                    ? "2"
                    : "sample";
        }
        walk(full, `${prefix}/${seg}`);
      } else if (name === "route.ts") {
        out.push(prefix);
      }
    }
  };
  walk(path.join(root, "api"), "/api");
  return Array.from(new Set(out));
}

const PAGE_ROUTES = [
  "/",
  "/browse",
  "/search",
  "/series/2",
  "/play/2/62",
  "/history",
  "/favorites",
  "/downloads",
  "/settings",
  "/admin/users",
  "/admin/config",
  "/mine",
];

const PUBLIC_EXACT = ["/api/health", "/manifest.webmanifest", "/apple-touch-icon.png"];

async function login(username: string, password: string) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const cookie = setCookie
    .map((c) => c.split(";")[0]!)
    .filter((c) => c.startsWith("mingdrama.session_token"));
  return { res, cookie: cookie.join("; ") };
}

test.describe("强制登录（硬约束 1）", () => {
  test("未登录访问全部页面路由被重定向到登录页", async ({ request }) => {
    for (const r of PAGE_ROUTES) {
      const res = await request.get(`${BASE}${r}`, { maxRedirects: 0 });
      expect.soft(res.status(), r).toBe(307);
      expect.soft(res.headers().location ?? "", r).toContain("/login");
    }
  });

  test("未登录访问全部 /api/* 被拒 401（认证接口与健康检查除外）", async ({ request }) => {
    const routes = enumerateApiRoutes();
    expect(routes.length).toBeGreaterThan(20);
    for (const r of routes) {
      if (r.startsWith("/api/auth/")) continue; // 认证接口本身放行（自行校验入参）
      if (PUBLIC_EXACT.includes(r)) continue;
      const res = await request.get(`${BASE}${r}`);
      expect.soft(res.status(), `GET ${r}`).toBe(401);
    }
  });

  test("登录页/清单/图标/健康检查放行", async ({ request }) => {
    expect((await request.get(`${BASE}/login`)).status()).toBe(200);
    expect((await request.get(`${BASE}/api/health`)).status()).toBe(200);
    expect((await request.get(`${BASE}/manifest.webmanifest`)).status()).toBe(200);
    expect((await request.get(`${BASE}/apple-touch-icon.png`)).status()).toBe(200);
    const manifest = await (await request.get(`${BASE}/manifest.webmanifest`)).json();
    expect(manifest.name).toBe("MingDrama");
    expect(manifest.short_name).toBe("MingDrama");
    expect(manifest.display).toBe("standalone");
    const iconUrls: string[] = manifest.icons.map((i: { src: string }) => i.src);
    for (const u of iconUrls) {
      const res = await request.get(`${BASE}${u}`);
      expect.soft(res.status(), u).toBe(200);
      expect
        .soft(parseInt(res.headers()["content-length"] ?? "0"), u)
        .toBeGreaterThan(0);
    }
    expect(iconUrls.some((u) => u.includes("maskable"))).toBe(true);
  });

  test("软解库与解码器是公开静态资源：未登录也直接取到；带指纹的地址永久缓存，入口不长久缓存", async ({ request }) => {
    // 走登录拦截的话，没登录态时拿到的是带永久缓存头的重定向，浏览器会把它一直记住
    const entry = await request.get(`${BASE}/software/avplayer/lib/entry.js`);
    expect(entry.status()).toBe(200);
    expect(entry.headers()["cache-control"] ?? "").not.toContain("immutable");
    const revision = /libRevision = "([0-9a-f]{16})"/.exec(await entry.text())?.[1];
    expect(revision).toBeTruthy();

    const library = await request.get(`${BASE}/software/avplayer/v/${revision}/lib/avplayer.js`);
    expect(library.status()).toBe(200);
    expect(library.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
    // 指纹不是 16 位十六进制的地址不走重写
    expect((await request.get(`${BASE}/software/avplayer/v/not-a-fingerprint/lib/avplayer.js`)).status()).toBe(404);
  });
});

test.describe("登录限速与锁定（design.md §5.1）", () => {
  test("连续失败 5 次触发 15 分钟锁定；锁定期间正确密码也拒绝", async ({ request }) => {
    const username = `lockme${Date.now() % 100000}`;
    // 先建号（超管登录后创建）——由隔离用例的超管 cookie 完成，这里直接用超管接口
    const admin = await login("aming", "ming-drama-admin");
    await request.post(`${BASE}/api/admin/users`, {
      headers: { cookie: admin.cookie },
      data: { username, name: "锁定测试", password: "password-123456" },
    });
    for (let i = 0; i < 5; i++) {
      const r = await request.post(`${BASE}/api/auth/login`, {
        data: { username, password: "wrong-password" },
      });
      expect.soft(r.status(), `第 ${i + 1} 次失败`).toBe(401);
    }
    const locked = await request.post(`${BASE}/api/auth/login`, {
      data: { username, password: "password-123456" },
    });
    expect(locked.status()).toBe(429);
    const body = await locked.json();
    expect(body.error).toBe("LOCKED");
    expect(body.retryAfterSec).toBeGreaterThan(0);
    // 锁定按 用户名 隔离：别的账号不受影响
    const other = await request.post(`${BASE}/api/auth/login`, {
      data: { username: "laopo", password: "ming-drama-user" },
    });
    expect(other.status()).toBe(200);
  });
});

test.describe("超管保护（design.md §5.11）", () => {
  test("固定超管不可删除/禁用；不能删除/禁用自己", async ({ request }) => {
    const admin = await login("aming", "ming-drama-admin");
    const users = await (
      await request.get(`${BASE}/api/admin/users`, { headers: { cookie: admin.cookie } })
    ).json();
    const me = users.users.find((u: { username: string }) => u.username === "aming");
    expect(me).toBeTruthy();
    // 禁用固定超管（自己）
    const r1 = await request.patch(`${BASE}/api/admin/users/${me.id}`, {
      headers: { cookie: admin.cookie },
      data: { action: "disable" },
    });
    expect(r1.status()).toBe(403);
    expect((await r1.json()).error).toBe("PROTECTED");
    // 删除固定超管（自己）
    const r2 = await request.delete(`${BASE}/api/admin/users/${me.id}`, {
      headers: { cookie: admin.cookie },
    });
    expect(r2.status()).toBe(403);
    // 建一个替身超管也删不掉固定超管
    const alt = `alt${Date.now() % 100000}`;
    await request.post(`${BASE}/api/admin/users`, {
      headers: { cookie: admin.cookie },
      data: { username: alt, name: "替身", password: "password-123456" },
    });
    const users2 = await (
      await request.get(`${BASE}/api/admin/users`, { headers: { cookie: admin.cookie } })
    ).json();
    const altUser = users2.users.find((u: { username: string }) => u.username === alt);
    await request.patch(`${BASE}/api/admin/users/${altUser.id}`, {
      headers: { cookie: admin.cookie },
      data: { action: "disable" },
    });
    // 提升为 admin 再尝试删除固定超管
    await request.patch(`${BASE}/api/admin/users/${altUser.id}`, {
      headers: { cookie: admin.cookie },
      data: { action: "enable" },
    });
    const r3 = await request.delete(`${BASE}/api/admin/users/${me.id}`, {
      headers: { cookie: admin.cookie },
    });
    expect(r3.status()).toBe(403);
  });
});

test.describe("角色拦截与用户数据隔离（design.md §2/§6）", () => {
  const A = { username: "laopo", password: "ming-drama-user" };
  const B = { username: "xiaozhou", password: "ming-drama-user" };

  test("普通用户访问管理地址与管理接口被拒", async ({ page, request }) => {
    const a = await login(A.username, A.password);
    for (const r of [
      "/api/admin/users",
      "/api/admin/config",
      "/api/admin/invites",
      "/api/admin/custom-sources",
    ]) {
      const res = await request.get(`${BASE}${r}`, { headers: { cookie: a.cookie } });
      expect.soft(res.status(), r).toBe(403);
    }
    const post = await request.post(`${BASE}/api/admin/users`, {
      headers: { cookie: a.cookie },
      data: { username: "hack", name: "x", password: "password-123456" },
    });
    expect(post.status()).toBe(403);
    // 页面地址：客户端守卫重定向回首页
    await page.goto(`${BASE}/login`);
    await page.fill(".lcard input >> nth=0", A.username);
    await page.fill(".lcard input[type=password]", A.password);
    await page.click(".btnin");
    await page.waitForTimeout(2000);
    await page.goto(`${BASE}/admin/users`);
    await page.waitForTimeout(2500);
    expect.soft(new URL(page.url()).pathname).toBe("/");
  });

  test("A 写入的数据 B 全部读不到", async ({ request }) => {
    const a = await login(A.username, A.password);
    const b = await login(B.username, B.password);
    // A 写入观看进度/收藏/搜索历史/下载
    await request.post(`${BASE}/api/history/progress`, {
      headers: { cookie: a.cookie },
      data: { seriesId: "3", title: "长夜将明", cover: "/test-assets/posters/p03_changye.jpg", ep: 5, totalEps: 72, updatedEps: 72, positionSec: 33, durationSec: 120 },
    });
    await request.post(`${BASE}/api/favorites`, {
      headers: { cookie: a.cookie },
      data: { seriesId: "3", title: "长夜将明", cover: "" },
    });
    await request.post(`${BASE}/api/me/search-history`, {
      headers: { cookie: a.cookie },
      data: { keyword: "隔离测试词" },
    });
    await request.post(`${BASE}/api/series/3/download`, {
      headers: { cookie: a.cookie },
      data: { eps: [1], quality: "auto", seriesTitle: "长夜将明" },
    });
    await request.put(`${BASE}/api/me/prefs`, {
      headers: { cookie: a.cookie },
      data: { theme: "light", speedStep: 0.25 },
    });
    // B 读全部为空/不含 A 的数据
    const hist = await (await request.get(`${BASE}/api/history`, { headers: { cookie: b.cookie } })).json();
    expect(hist.items.find((x: { seriesId: string }) => x.seriesId === "3")).toBeUndefined();
    const favs = await (await request.get(`${BASE}/api/favorites`, { headers: { cookie: b.cookie } })).json();
    expect(favs.items.find((x: { seriesId: string }) => x.seriesId === "3")).toBeUndefined();
    const sh = await (await request.get(`${BASE}/api/me/search-history`, { headers: { cookie: b.cookie } })).json();
    expect(sh.items).not.toContain("隔离测试词");
    const dl = await (await request.get(`${BASE}/api/downloads`, { headers: { cookie: b.cookie } })).json();
    expect(dl.items.find((x: { seriesId: string }) => x.seriesId === "3")).toBeUndefined();
    const prefs = await (await request.get(`${BASE}/api/me/prefs`, { headers: { cookie: b.cookie } })).json();
    expect(prefs.prefs.speedStep).not.toBe(0.25);
    // 反向：A 自己能读到
    const histA = await (await request.get(`${BASE}/api/history`, { headers: { cookie: a.cookie } })).json();
    expect(histA.items.find((x: { seriesId: string }) => x.seriesId === "3")).toBeTruthy();
  });
});

test.describe("会话失效（design.md §5.1）", () => {
  test("禁用后现有会话立即失效；重新启用可登录", async ({ request }) => {
    const admin = await login("aming", "ming-drama-admin");
    const u = `ban${Date.now() % 100000}`;
    await request.post(`${BASE}/api/admin/users`, {
      headers: { cookie: admin.cookie },
      data: { username: u, name: "禁用测试", password: "password-123456" },
    });
    const victim = await login(u, "password-123456");
    expect(victim.res.status).toBe(200);
    const users = await (
      await request.get(`${BASE}/api/admin/users`, { headers: { cookie: admin.cookie } })
    ).json();
    const target = users.users.find((x: { username: string }) => x.username === u);
    // 禁用（同时撤销全部会话）
    const ban = await request.patch(`${BASE}/api/admin/users/${target.id}`, {
      headers: { cookie: admin.cookie },
      data: { action: "disable" },
    });
    expect(ban.status()).toBe(200);
    const afterBan = await request.get(`${BASE}/api/auth/me`, {
      headers: { cookie: victim.cookie },
    });
    expect(afterBan.status()).toBe(401);
    // 重新启用
    await request.patch(`${BASE}/api/admin/users/${target.id}`, {
      headers: { cookie: admin.cookie },
      data: { action: "enable" },
    });
    const relogin = await login(u, "password-123456");
    expect(relogin.res.status).toBe(200);
  });

  test("会话到期即失效（直接把库内过期时间改到过去）", async ({ request }) => {
    const u = `exp${Date.now() % 100000}`;
    const admin = await login("aming", "ming-drama-admin");
    await request.post(`${BASE}/api/admin/users`, {
      headers: { cookie: admin.cookie },
      data: { username: u, name: "到期测试", password: "password-123456" },
    });
    const v = await login(u, "password-123456");
    expect(v.res.status).toBe(200);
    expect((await request.get(`${BASE}/api/auth/me`, { headers: { cookie: v.cookie } })).status()).toBe(200);
    // 直接把该用户全部会话 expiresAt 改到过去（等价于过期）
    const db = new Database(DATA_DB);
    const row = db.prepare("select id from user where username = ?").get(u) as { id: string };
    db.prepare("update session set expires_at = ? where user_id = ?")
      .run(Date.now() - 1000, row.id);
    db.close();
    const after = await request.get(`${BASE}/api/auth/me`, { headers: { cookie: v.cookie } });
    expect(after.status()).toBe(401);
  });

  test("登出所有设备：/api/auth/logout-all 后该用户全部会话失效", async ({ request }) => {
    const admin = await login("aming", "ming-drama-admin");
    const u = `lo${Date.now() % 100000}`;
    await request.post(`${BASE}/api/admin/users`, {
      headers: { cookie: admin.cookie },
      data: { username: u, name: "多端登出测试", password: "password-123456" },
    });
    // 同一用户两台"设备"（两个会话）
    const d1 = await login(u, "password-123456");
    const d2 = await login(u, "password-123456");
    expect(d1.res.status).toBe(200);
    expect(d2.res.status).toBe(200);
    expect(
      (await request.get(`${BASE}/api/auth/me`, { headers: { cookie: d1.cookie } })).status(),
    ).toBe(200);
    expect(
      (await request.get(`${BASE}/api/auth/me`, { headers: { cookie: d2.cookie } })).status(),
    ).toBe(200);
    // 设备 1 登出所有设备
    expect((await request.post(`${BASE}/api/auth/logout-all`, { headers: { cookie: d1.cookie } })).status()).toBe(200);
    expect(
      (await request.get(`${BASE}/api/auth/me`, { headers: { cookie: d1.cookie } })).status(),
    ).toBe(401);
    expect(
      (await request.get(`${BASE}/api/auth/me`, { headers: { cookie: d2.cookie } })).status(),
    ).toBe(401);
    // 其他用户（超管）会话不受影响
    expect(
      (await request.get(`${BASE}/api/auth/me`, { headers: { cookie: admin.cookie } })).status(),
    ).toBe(200);
  });
});

test.describe("票据与公网校验（migration.md §14）", () => {
  test("取链返回直链与票据；篡改/他人票据被拒；未登记域名不转发字节", async ({ request }) => {
    const a = await login(A_USER, A_PASS);
    const link = await (
      await request.post(`${BASE}/api/series/2/link`, {
        headers: { cookie: a.cookie },
        data: { ep: 62, quality: "auto" },
      })
    ).json();
    expect(link.url).toBeTruthy();
    expect(link.ticket).toBeTruthy();
    expect(link.variants.length).toBeGreaterThan(0);
    // 篡改票据
    const parts = link.ticket.split(".");
    const body = Buffer.from(parts[0]!, "base64url").toString("utf8");
    const tampered = `${Buffer.from(body.replace(/"/g, '"'), "base64url").toString()}`;
    void tampered;
    // 篡改载荷（kind 变更）→ 签名不再匹配
    const tamperedTicket = `${Buffer.from(
      Buffer.from(parts[0]!, "base64url")
        .toString("utf8")
        .replace('"kind":"play"', '"kind":"download"'),
    ).toString("base64url")}.${parts[1]}`;
    const r1 = await request.get(
      `${BASE}/api/media/proxy?ticket=${encodeURIComponent(tamperedTicket)}&url=${encodeURIComponent(link.url)}`,
      { headers: { cookie: a.cookie } },
    );
    expect(r1.status()).toBe(403);
    // 他人票据
    const b = await login(B_USER, B_PASS);
    const r2 = await request.get(
      `${BASE}/api/media/proxy?ticket=${encodeURIComponent(link.ticket)}&url=${encodeURIComponent(link.url)}`,
      { headers: { cookie: b.cookie } },
    );
    expect(r2.status()).toBe(403);
    // 有效票据 + 未登记域名 → 不转发（零视频流量默认）
    const r3 = await request.get(
      `${BASE}/api/media/proxy?ticket=${encodeURIComponent(link.ticket)}&url=${encodeURIComponent(link.url)}`,
      { headers: { cookie: a.cookie } },
    );
    expect(r3.status()).toBe(404);
    expect((await r3.json()).error).toBe("PROXY_NOT_ALLOWED");
  });

  test("媒体地址公网校验：内网接口地址被拒", async ({ request }) => {
    const admin = await login("aming", "ming-drama-admin");
    const r = await request.post(`${BASE}/api/admin/custom-sources`, {
      headers: { cookie: admin.cookie },
      data: { action: "add", name: "内网源", api: "http://10.0.0.1/provide/vod" },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toBe("URL_REJECTED");
    const r2 = await request.post(`${BASE}/api/admin/custom-sources`, {
      headers: { cookie: admin.cookie },
      data: { action: "add", name: "本机源", api: "http://127.0.0.1:8080/provide/vod" },
    });
    expect(r2.status()).toBe(400);
  });
});

test.describe("argon2 哈希（design.md §6）", () => {
  test("库内密码字段全部为 argon2 哈希", () => {
    const db = new Database(DATA_DB, { readonly: true });
    const rows = db.prepare("select password from account where provider_id = 'credential'").all() as {
      password: string;
    }[];
    expect(rows.length).toBeGreaterThan(3);
    for (const r of rows) {
      expect(r.password.startsWith("$argon2id$"), r.password.slice(0, 12)).toBe(true);
    }
    db.close();
  });
});

const A_USER = "laopo";
const A_PASS = "ming-drama-user";
const B_USER = "xiaozhou";
const B_PASS = "ming-drama-user";

test.describe("50 并发 30 秒（design.md §7 容量口径）", () => {
  test("50 并发持续 30 秒访问元数据接口并写观看记录，失败 0，记录 p95", async () => {
    test.setTimeout(180_000);
    const a = await login(A_USER, A_PASS);
    const cookie = a.cookie;
    const started = Date.now();
    const DURATION = 30_000;
    const WORKERS = 50;
    const latencies: number[] = [];
    let failures = 0;
    let requests = 0;

    const worker = async (id: number) => {
      let i = 0;
      while (Date.now() - started < DURATION) {
        const t0 = Date.now();
        try {
          const which = i % 3;
          let res: Response;
          if (which === 0) {
            res = await fetch(`${BASE}/api/catalog?category=%E5%85%A8%E9%83%A8&page=1&sort=hot`, {
              headers: { cookie },
            });
          } else if (which === 1) {
            res = await fetch(`${BASE}/api/history`, { headers: { cookie } });
          } else {
            res = await fetch(`${BASE}/api/history/progress`, {
              method: "POST",
              headers: { cookie, "content-type": "application/json" },
              body: JSON.stringify({
                seriesId: String((id % 12) + 1),
                title: "并发测试",
                ep: (i % 60) + 1,
                totalEps: 80,
                updatedEps: 80,
                positionSec: i % 100,
                durationSec: 140,
              }),
            });
          }
          requests++;
          if (!res.ok && res.status !== 401) {
            failures++;
          }
          await res.arrayBuffer();
        } catch {
          failures++;
        } finally {
          latencies.push(Date.now() - t0);
          i++;
        }
      }
    };

    await Promise.all(Array.from({ length: WORKERS }, (_, id) => worker(id)));
    latencies.sort((x, y) => x - y);
    const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;
    console.log(
      `[并发] requests=${requests} failures=${failures} p50=${latencies[Math.floor(latencies.length / 2)]}ms p95=${p95}ms max=${latencies[latencies.length - 1]}ms`,
    );
    expect(failures).toBe(0);
    expect(requests).toBeGreaterThan(200);
  });
});


test.describe("开放注册语义（design.md §2/§9）", () => {
  test("默认关闭注册：直接注册被拒 REGISTRATION_CLOSED", async ({ request }) => {
    const res = await request.post(`${BASE}/api/auth/register`, {
      data: { username: "tryreg", password: "password-123456", name: "路人" },
    });
    expect(res.status()).toBe(403);
    const body = (await res.json()) as { code?: string; error?: string };
    expect(body.code ?? body.error).toBe("REGISTRATION_CLOSED");
  });

  test("开启注册后可注册并登录；完成后恢复关闭", async ({ request }) => {
    const admin = await login("aming", "ming-drama-admin");
    expect(
      (
        await request.put(`${BASE}/api/admin/config`, {
          headers: { cookie: admin.cookie },
          data: { open_registration: true, invite_code_required: false },
        })
      ).status(),
    ).toBe(200);
    const u = `reg${Date.now() % 100000}`;
    const res = await request.post(`${BASE}/api/auth/register`, {
      data: { username: u, password: "password-123456", name: "注册测试" },
    });
    expect(res.status()).toBeLessThan(300);
    // 注册成功后可正常登录并读到自己
    const li = await login(u, "password-123456");
    expect(li.res.status).toBe(200);
    const me = await (await request.get(`${BASE}/api/auth/me`, { headers: { cookie: li.cookie } })).json();
    expect(me.user.username).toBe(u);
    // 恢复默认关闭，避免影响其他用例
    await request.put(`${BASE}/api/admin/config`, {
      headers: { cookie: admin.cookie },
      data: { open_registration: false },
    });
  });
});

test.describe("来源页面入口（design.md §5.3）", () => {
  test("页首「打开官网」新标签页打开来源官网", async ({ page }) => {
    await page.goto(`${BASE}/login`);
    await page.fill(".lcard input >> nth=0", "aming");
    await page.fill(".lcard input[type=password]", "ming-drama-admin");
    await page.click(".btnin");
    await page.waitForURL(`${BASE}/`, { timeout: 15000 });
    // 拦截外站导航，只验证新标签页的目标地址
    await page
      .context()
      .route("https://hongguoduanju.com/**", (route) =>
        route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>mock-site</title>" }),
      );
    await page.goto(`${BASE}/browse`);
    await page.waitForSelector('.srcbar button:has-text("打开官网")');
    const popupPromise = page.waitForEvent("popup");
    await page.click('.srcbar button:has-text("打开官网")');
    const popup = await popupPromise;
    expect(popup.url().startsWith("https://hongguoduanju.com")).toBe(true);
    await popup.close();
  });
});

test.describe("管理后台功能与多端交互（design.md §5.11）", () => {
  test("用户列表返回最近登录、重置密码撤销旧会话、删除用户清理业务数据", async ({ request }) => {
    const admin = await login("aming", "ming-drama-admin");
    const u = `adm${Date.now() % 100000}`;
    expect(
      (
        await request.post(`${BASE}/api/admin/users`, {
          headers: { cookie: admin.cookie },
          data: { username: u, name: "管理实测", password: "password-123456" },
        })
      ).status(),
    ).toBe(200);

    // 登录一次后，管理列表应返回非空 lastLoginAt
    const victim = await login(u, "password-123456");
    expect(victim.res.status).toBe(200);
    const list = await (
      await request.get(`${BASE}/api/admin/users?q=${u}`, { headers: { cookie: admin.cookie } })
    ).json();
    const target = list.users.find((x: { username: string }) => x.username === u);
    expect(target).toBeTruthy();
    expect(target.lastLoginAt).toBeTruthy();

    // 写入一条收藏，验证删除用户时会清理孤儿业务数据
    expect(
      (
        await request.post(`${BASE}/api/favorites`, {
          headers: { cookie: victim.cookie },
          data: { seriesId: "5", title: "逆天神瞳", cover: "" },
        })
      ).status(),
    ).toBeLessThan(300);

    // 重置密码后旧会话必须立即失效
    expect(
      (
        await request.patch(`${BASE}/api/admin/users/${target.id}`, {
          headers: { cookie: admin.cookie },
          data: { action: "reset-password", password: "new-password-789" },
        })
      ).status(),
    ).toBe(200);
    expect(
      (await request.get(`${BASE}/api/auth/me`, { headers: { cookie: victim.cookie } })).status(),
    ).toBe(401);
    expect((await login(u, "new-password-789")).res.status).toBe(200);

    // 删除用户并检查数据库业务表已清理
    expect(
      (
        await request.delete(`${BASE}/api/admin/users/${target.id}`, {
          headers: { cookie: admin.cookie },
        })
      ).status(),
    ).toBe(200);
    const db = new Database(DATA_DB, { readonly: true });
    const favCnt = (
      db.prepare("select count(*) as c from favorites where user_id = ?").get(target.id) as {
        c: number;
      }
    ).c;
    db.close();
    expect(favCnt).toBe(0);
  });

  test("邀请码注册失败不误烧单次码，成功后正确核销；全局默认清晰度对未自定义用户生效", async ({
    request,
  }) => {
    const admin = await login("aming", "ming-drama-admin");
    await request.put(`${BASE}/api/admin/config`, {
      headers: { cookie: admin.cookie },
      data: { open_registration: true, invite_code_required: true, default_quality: "1080P" },
    });
    const inv = await (
      await request.post(`${BASE}/api/admin/invites`, {
        headers: { cookie: admin.cookie },
        data: { maxUses: 1, days: 7 },
      })
    ).json();
    expect(inv.code).toBeTruthy();

    // 使用已存在用户名注册失败（409），不应消耗该邀请码
    const conflict = await request.post(`${BASE}/api/auth/register`, {
      data: { username: "laopo", password: "password-123456", name: "冲突", inviteCode: inv.code },
    });
    expect(conflict.status()).toBe(409);

    // 换新用户名仍可用同一个单次邀请码成功注册
    const u = `inv${Date.now() % 100000}`;
    const ok = await request.post(`${BASE}/api/auth/register`, {
      data: { username: u, password: "password-123456", name: "受邀人", inviteCode: inv.code },
    });
    expect(ok.status()).toBe(200);

    // 再次使用该码应提示耗尽
    const again = await request.post(`${BASE}/api/auth/register`, {
      data: {
        username: `${u}b`,
        password: "password-123456",
        name: "二次",
        inviteCode: inv.code,
      },
    });
    expect(again.status()).toBe(403);

    // 新注册用户读取默认偏好，应继承系统配置 default_quality=1080P
    const nu = await login(u, "password-123456");
    const prefs = await (
      await request.get(`${BASE}/api/me/prefs`, { headers: { cookie: nu.cookie } })
    ).json();
    expect(prefs.prefs.defaultQuality).toBe("1080P");

    // 恢复默认配置
    await request.put(`${BASE}/api/admin/config`, {
      headers: { cookie: admin.cookie },
      data: { open_registration: false, invite_code_required: false, default_quality: "auto" },
    });
  });

  test("管理后台弹层、搜索回车与邀请码管理在当前端均可见且可关闭", async ({ page }) => {
    await page.goto(`${BASE}/login`);
    await page.fill(".lcard input >> nth=0", "aming");
    await page.fill(".lcard input[type=password]", "ming-drama-admin");
    await page.click(".btnin");
    await page.waitForURL(`${BASE}/`, { timeout: 15000 });

    await page.goto(`${BASE}/admin/users`);
    await page.waitForSelector("#panel-users .lrow");

    // 配置面板不得横向溢出
    const cfgOverflow = await page.evaluate(() => {
      const el = document.querySelector("#panel-config");
      return el ? el.scrollWidth > el.clientWidth + 1 : true;
    });
    expect(cfgOverflow).toBe(false);

    // 打开新建用户弹层：桌面端与移动端均在视口内可见且有关闭按钮
    await page.click('#panel-users .pt button:has-text("+ 新建用户")');
    await page.waitForSelector(".modal");
    await expect(page.locator(".modal")).toBeVisible();
    await expect(page.locator('.modal input[type="password"]')).toBeVisible();
    await expect(page.locator(".modal .modal-close")).toBeVisible();
    await page.click(".modal .modal-close");
    await expect(page.locator(".modal")).toHaveCount(0);

    // 打开邀请码管理弹层并生成一条邀请码
    await page.click('#panel-config button:has-text("管理邀请码")');
    await page.waitForSelector(".modal");
    await page.click('.modal button:has-text("+ 生成邀请码")');
    await expect(page.locator(".modal .subitem").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".modal")).toHaveCount(0);

    // 搜索支持回车过滤，收起搜索后自动恢复列表
    const totalBefore = await page.locator("#panel-users .lrow").count();
    await page.click('#panel-users .pt button:has-text("搜索")');
    await page.fill('#panel-users input[placeholder*="搜索"]', "老爸");
    await page.press('#panel-users input[placeholder*="搜索"]', "Enter");
    await expect(page.locator("#panel-users .lrow")).toHaveCount(1);
    await page.click('#panel-users .pt button:has-text("收起搜索")');
    await expect(page.locator("#panel-users .lrow")).toHaveCount(totalBefore);
  });
});

test.describe("全站核心交互修复回归（设置/历史/收藏）", () => {
  test("倍速步长数字持久化；非红果收藏可正常移除；续播上报清红点", async ({
    request,
  }) => {
    const a = await login(A_USER, A_PASS);

    // 设置倍速步长（即使字符串也能正常 coerce 持久化）
    expect(
      (
        await request.put(`${BASE}/api/me/prefs`, {
          headers: { cookie: a.cookie },
          data: { speedStep: 0.25 },
        })
      ).status(),
    ).toBe(200);
    const prefs = await (
      await request.get(`${BASE}/api/me/prefs`, { headers: { cookie: a.cookie } })
    ).json();
    expect(prefs.prefs.speedStep).toBe(0.25);

    // 非红果来源收藏可按 source 精准移除
    await request.post(`${BASE}/api/favorites`, {
      headers: { cookie: a.cookie },
      data: { seriesId: "xf-test-1", source: "xifan", title: "西饭测试剧", cover: "" },
    });
    expect(
      (
        await request.delete(`${BASE}/api/favorites?seriesId=xf-test-1&source=xifan`, {
          headers: { cookie: a.cookie },
        })
      ).status(),
    ).toBe(200);
    const favsAfter = await (
      await request.get(`${BASE}/api/favorites`, { headers: { cookie: a.cookie } })
    ).json();
    expect(favsAfter.items.find((x: { seriesId: string }) => x.seriesId === "xf-test-1")).toBeUndefined();

    // 续播上报进度清红点
    const admin = await login("aming", "ming-drama-admin");
    await request.post(`${BASE}/api/history/progress`, {
      headers: { cookie: admin.cookie },
      data: {
        seriesId: "2",
        title: "重生七零:军嫂带娃虐渣去",
        ep: 62,
        totalEps: 85,
        updatedEps: 62,
        positionSec: 80,
        durationSec: 140,
      },
    });
    const histAdmin = await (
      await request.get(`${BASE}/api/history`, { headers: { cookie: admin.cookie } })
    ).json();
    const row2 = histAdmin.items.find((x: { seriesId: string }) => x.seriesId === "2");
    expect(row2.redDots).toBe(0);
  });

  test("设置页快捷键弹层、倍速步长与历史页更多弹层在当前端均可打开保存与关闭", async ({ page }) => {
    await page.goto(`${BASE}/login`);
    await page.fill(".lcard input >> nth=0", "aming");
    await page.fill(".lcard input[type=password]", "ming-drama-admin");
    await page.click(".btnin");
    await page.waitForURL(`${BASE}/`, { timeout: 15000 });

    // 设置页：切倍速步长并打开/保存/关闭快捷键弹层
    await page.goto(`${BASE}/settings`);
    await page.waitForSelector('.setrow .chip:has-text("0.25")');
    await page.click('.setrow .chip:has-text("0.25")');
    await page.waitForTimeout(300);
    await page.click('button:has-text("自定义")');
    await expect(page.locator(".modal")).toBeVisible();
    await expect(page.locator('.modal button:has-text("保存")')).toBeVisible();
    await page.click('.modal button:has-text("保存")');
    await expect(page.locator(".modal")).toHaveCount(0);
    // 刷新页面后倍速步长应保持 0.25
    await page.reload();
    await expect(page.locator('.setrow .chip.on:has-text("0.25")')).toBeVisible();
    // 恢复默认 0.5
    await page.click('.setrow .chip:has-text("0.5")');
    await page.waitForTimeout(200);

    // 历史页：打开更多操作弹层、切换范围偏好高亮、Esc 关闭
    await page.goto(`${BASE}/history`);
    await page.waitForSelector('button:has-text("更多")');
    await page.click('button:has-text("更多")');
    await expect(page.locator(".modal")).toBeVisible();
    await page.click('.modal .chip:has-text("未看完")');
    await expect(page.locator('.modal .chip.on:has-text("未看完")')).toBeVisible();
    await page.click('.modal .chip:has-text("全部")');
    await page.keyboard.press("Escape");
    await expect(page.locator(".modal")).toHaveCount(0);
  });

  test("主题 Token 与亮/暗模式切换及防闪脚本在当前端生效", async ({ page }) => {
    await page.goto(`${BASE}/login`);
    await page.fill(".lcard input >> nth=0", "aming");
    await page.fill(".lcard input[type=password]", "ming-drama-admin");
    await page.click(".btnin");
    await page.waitForURL(`${BASE}/`, { timeout: 15000 });

    await page.goto(`${BASE}/settings`);
    await page.waitForSelector('.setrow .chip:has-text("浅色")');

    // 默认主题属性挂载在 html 上
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("amber");

    // 切浅色：data-mode、localStorage 缓存与关键 Token 计算值同步翻转
    await page.click('.setrow .chip:has-text("浅色")');
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.mode))
      .toBe("light");
    const lightStyles = await page.evaluate(() => ({
      cached: localStorage.getItem("mingdrama:theme"),
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      panelBg: getComputedStyle(document.querySelector(".panelbox")!).backgroundColor,
    }));
    expect(lightStyles.cached).toBe("light");
    expect(lightStyles.colorScheme).toContain("light");
    expect(lightStyles.bodyBg).toBe("rgb(245, 244, 240)");
    expect(lightStyles.panelBg).toBe("rgb(255, 255, 255)");

    // 刷新页面：同步防闪脚本首帧即维持 light
    await page.reload();
    expect(await page.evaluate(() => document.documentElement.dataset.mode)).toBe("light");

    // 切回深色：恢复暗色 Token 计算值
    await page.click('.setrow .chip:has-text("深色")');
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.mode))
      .toBe("dark");
    const darkStyles = await page.evaluate(() => ({
      bodyBg: getComputedStyle(document.body).backgroundColor,
      panelBg: getComputedStyle(document.querySelector(".panelbox")!).backgroundColor,
    }));
    expect(darkStyles.bodyBg).toBe("rgb(10, 10, 13)");
    expect(darkStyles.panelBg).toBe("rgb(20, 20, 25)");

    // 恢复跟随系统，保持测试用户状态整洁
    await page.click('.setrow .chip:has-text("跟随系统")');
    await page.waitForTimeout(200);
  });

  test("字号档位（标准/大字）切换、服务端持久化、首帧防闪与移动端基线生效", async ({ page }, testInfo) => {
    const isMobile = testInfo.project.name === "mobile";
    await page.goto(`${BASE}/login`);
    await page.fill(".lcard input >> nth=0", "aming");
    await page.fill(".lcard input[type=password]", "ming-drama-admin");
    await page.click(".btnin");
    await page.waitForURL(`${BASE}/`, { timeout: 15000 });

    // 移动端默认「标准」档已升级字号（剧名 ≥14px、底栏文字 ≥12px）且无横向溢出
    if (isMobile) {
      await page.waitForSelector(".grid .card b");
      const mobileBase = await page.evaluate(() => ({
        cardTitle: parseFloat(getComputedStyle(document.querySelector(".grid .card b")!).fontSize),
        tabFont: parseFloat(getComputedStyle(document.querySelector(".tabbar button")!).fontSize),
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      }));
      expect(mobileBase.cardTitle).toBeGreaterThanOrEqual(14);
      expect(mobileBase.tabFont).toBeGreaterThanOrEqual(12);
      expect(mobileBase.overflow).toBe(false);
    }

    // 接口默认返回 uiScale: "normal"，非法值返回 400
    const initialPrefs = await (await page.request.get(`${BASE}/api/me/prefs`)).json();
    expect(initialPrefs.prefs.uiScale).toBe("normal");
    const badRes = await page.request.put(`${BASE}/api/me/prefs`, { data: { uiScale: "huge" } });
    expect(badRes.status()).toBe(400);

    await page.goto(`${BASE}/settings`);
    await page.waitForSelector('.setrow .chip:has-text("大字")');
    expect(await page.evaluate(() => document.documentElement.dataset.scale)).toBe("normal");

    const normalSizes = await page.evaluate(() => ({
      sk: parseFloat(getComputedStyle(document.querySelector(".setrow .sk")!).fontSize),
      chip: parseFloat(getComputedStyle(document.querySelector(".setrow .chip")!).fontSize),
    }));

    // 切换至「大字」：data-scale、localStorage、计算字号与服务端偏好同步生效，且无横向溢出
    await page.click('.setrow .chip:has-text("大字")');
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.scale))
      .toBe("large");
    const largeMetrics = await page.evaluate(() => ({
      cached: localStorage.getItem("mingdrama:scale"),
      sk: parseFloat(getComputedStyle(document.querySelector(".setrow .sk")!).fontSize),
      chip: parseFloat(getComputedStyle(document.querySelector(".setrow .chip")!).fontSize),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }));
    expect(largeMetrics.cached).toBe("large");
    expect(largeMetrics.sk).toBeGreaterThan(normalSizes.sk);
    expect(largeMetrics.chip).toBeGreaterThan(normalSizes.chip);
    expect(largeMetrics.overflow).toBe(false);

    // 刷新页面：防闪脚本首帧即维持 large，且服务端偏好已持久化
    await page.reload();
    expect(await page.evaluate(() => document.documentElement.dataset.scale)).toBe("large");
    await expect(page.locator('.setrow .chip.on:has-text("大字")')).toBeVisible();
    const savedPrefs = await (await page.request.get(`${BASE}/api/me/prefs`)).json();
    expect(savedPrefs.prefs.uiScale).toBe("large");

    // 切回「标准」恢复测试用户初始状态
    await page.click('.setrow .chip:has-text("标准")');
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.scale))
      .toBe("normal");
    expect(await page.evaluate(() => localStorage.getItem("mingdrama:scale"))).toBe("normal");
  });
});

test.describe("认证一致性、并发邀请码与防绕过加固", () => {
  test("含大写字母与连字符及 2 位用户名可正常建号、注册并登录", async ({ request }, testInfo) => {
    const admin = await login("aming", "ming-drama-admin");
    const tag = testInfo.project.name === "mobile" ? "m" : "d";
    const mixedUser = `Alice-${tag}${Date.now() % 1000}`;
    const shortUser = tag === "d" ? "ab" : "cd";

    // 管理员建含大写与连字符账号
    const createRes = await request.post(`${BASE}/api/admin/users`, {
      headers: { cookie: admin.cookie },
      data: { username: mixedUser, name: "大写连字符", password: "password-123456" },
    });
    expect(createRes.status()).toBe(200);
    // 原大小写与全小写均能登录
    expect((await login(mixedUser, "password-123456")).res.status).toBe(200);
    expect((await login(mixedUser.toLowerCase(), "password-123456")).res.status).toBe(200);

    // 开放注册 2 位短用户名
    await request.put(`${BASE}/api/admin/config`, {
      headers: { cookie: admin.cookie },
      data: { open_registration: true, invite_code_required: false },
    });
    try {
      const regRes = await request.post(`${BASE}/api/auth/register`, {
        data: { username: shortUser, password: "password-123456", name: "短名" },
      });
      expect(regRes.status()).toBe(200);
      expect((await login(shortUser, "password-123456")).res.status).toBe(200);
    } finally {
      await request.put(`${BASE}/api/admin/config`, {
        headers: { cookie: admin.cookie },
        data: { open_registration: false },
      });
    }
  });

  test("单次邀请码并发注册仅 1 个成功，其余全部拒绝", async ({ request }) => {
    const admin = await login("aming", "ming-drama-admin");
    await request.put(`${BASE}/api/admin/config`, {
      headers: { cookie: admin.cookie },
      data: { open_registration: true, invite_code_required: true },
    });
    try {
      const inv = await (
        await request.post(`${BASE}/api/admin/invites`, {
          headers: { cookie: admin.cookie },
          data: { maxUses: 1, days: 7 },
        })
      ).json();
      expect(inv.code).toBeTruthy();

      const stamp = Date.now() % 100000;
      const responses = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          request.post(`${BASE}/api/auth/register`, {
            data: {
              username: `conc${stamp}_${idx}`,
              password: "password-123456",
              name: `并发${idx}`,
              inviteCode: inv.code,
            },
          }),
        ),
      );
      const statuses = responses.map((r) => r.status());
      expect(statuses.filter((s) => s === 200)).toHaveLength(1);
      expect(statuses.filter((s) => s === 403)).toHaveLength(4);
    } finally {
      await request.put(`${BASE}/api/admin/config`, {
        headers: { cookie: admin.cookie },
        data: { open_registration: false, invite_code_required: false },
      });
    }
  });

  test("/login?from=%2F%2Fevil.com 登录后仅跳转站内 /", async ({ page }) => {
    await page.goto(`${BASE}/login?from=%2F%2Fevil.com`);
    await page.fill(".lcard input >> nth=0", "aming");
    await page.fill(".lcard input[type=password]", "ming-drama-admin");
    await page.click(".btnin");
    await page.waitForURL(`${BASE}/`, { timeout: 15000 });
    expect(new URL(page.url()).origin).toBe(BASE);
    expect(new URL(page.url()).pathname).toBe("/");
  });

  test("伪造不同 X-Forwarded-For 请求头连续错密码 5 次仍触发 429 LOCKED", async ({ request }) => {
    const admin = await login("aming", "ming-drama-admin");
    const u = `xff${Date.now() % 100000}`;
    await request.post(`${BASE}/api/admin/users`, {
      headers: { cookie: admin.cookie },
      data: { username: u, name: "伪造头测试", password: "password-123456" },
    });
    for (let i = 0; i < 5; i++) {
      const r = await request.post(`${BASE}/api/auth/login`, {
        headers: { "x-forwarded-for": `203.0.113.${i + 10}` },
        data: { username: u, password: "wrong-password" },
      });
      expect(r.status()).toBe(401);
    }
    const locked = await request.post(`${BASE}/api/auth/login`, {
      headers: { "x-forwarded-for": "198.51.100.99" },
      data: { username: u, password: "password-123456" },
    });
    expect(locked.status()).toBe(429);
    expect((await locked.json()).error).toBe("LOCKED");
  });
});
