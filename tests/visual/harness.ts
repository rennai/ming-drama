import { chromium, type Browser, type Page } from "@playwright/test";
import type { BrowserContext } from "@playwright/test";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

export type { BrowserContext };

const ROOT = process.cwd();
const PROTO = path.join(ROOT, "design-demos", "01-portal.html");
const OUT = path.join(ROOT, "__vis__");

export const WIDTHS = [1280, 820, 390] as const;
export const ROUTES = [
  { key: "home", label: "首页", protoBtn: "首页", path: "/" },
  { key: "browse", label: "找剧", protoBtn: "找剧", path: "/browse" },
  { key: "search", label: "搜索", protoBtn: "搜索", path: "/search" },
  { key: "series", label: "详情", protoBtn: "详情", path: "/series/2" },
  { key: "play", label: "播放页", protoBtn: "播放页", path: "/play/2/62" },
  { key: "history", label: "历史播放", protoBtn: "历史播放", path: "/history" },
  { key: "favorites", label: "收藏与上新", protoBtn: "收藏与上新", path: "/favorites" },
  { key: "downloads", label: "下载历史", protoBtn: "下载历史", path: "/downloads" },
  { key: "settings", label: "个人设置", protoBtn: "个人设置", path: "/settings" },
  { key: "admin", label: "管理后台", protoBtn: "管理后台", path: "/admin/users" },
  { key: "mine", label: "我的", protoBtn: "我的", path: "/mine" },
  { key: "login", label: "登录", protoBtn: "登录", path: "/login" },
] as const;

/** 掩码（登记于 docs/ui-deltas.md）：新增控件入口/静态文案差 */
export const MASKS: Record<string, { x: number; y: number; w: number; h: number }[]> = {
  // 「我的」页下载历史计数：原型静态文案写 4 条、种子实为 3 条（其余行一致）
  "mine-1280": [{ x: 130, y: 215, w: 1000, h: 60 }],
  "mine-820": [{ x: 130, y: 215, w: 700, h: 60 }],
  "mine-390": [{ x: 120, y: 215, w: 260, h: 60 }],
  // 历史播放底部「更多」入口（design.md §5.7 范围偏好/折叠/分组）
  "history-1280": [{ x: 900, y: 380, w: 300, h: 40 }],
  "history-820": [{ x: 520, y: 380, w: 300, h: 40 }],
  "history-390": [{ x: 180, y: 560, w: 210, h: 40 }],
  // 登录页密码输入（原型演示预填 123456，真实应用为空；移除公告条后卡片居中）
  "login-1280": [{ x: 460, y: 340, w: 360, h: 110 }],
  "login-820": [{ x: 230, y: 340, w: 360, h: 110 }],
  "login-390": [{ x: 20, y: 390, w: 350, h: 110 }],
};

let browser: Browser | null = null;
export async function getBrowser(): Promise<Browser> {
  if (!browser) browser = await chromium.launch();
  return browser;
}

const cdnCache = new Map<string, { contentType: string; body: Buffer }>();

/** 原型会话：单页面复用，切路由/宽度；锁定态用派生副本 */
export class ProtoSession {
  private page: Page | null = null;
  private ctx: BrowserContext | null = null;
  private lockedPage: Page | null = null;

  async ensure(): Promise<Page> {
    if (this.page) return this.page;
    const b = await getBrowser();
    this.ctx = await b.newContext({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 1 });
    await this.ctx.route("**://unpkg.com/**", async (route) => {
      const url = route.request().url();
      const hit = cdnCache.get(url);
      if (hit) {
        await route.fulfill({ status: 200, contentType: hit.contentType, body: hit.body });
        return;
      }
      try {
        const res = await fetch(url.replace("http://", "https://"));
        const body = Buffer.from(await res.arrayBuffer());
        cdnCache.set(url, { contentType: res.headers.get("content-type") ?? "application/javascript", body });
        await route.fulfill({ status: 200, contentType: cdnCache.get(url)!.contentType, body });
      } catch {
        await route.abort();
      }
    });
    this.page = await this.ctx.newPage();
    return this.page;
  }

  private async load(locked: boolean): Promise<Page> {
    if (locked) {
      if (this.lockedPage) return this.lockedPage;
      const b = await getBrowser();
      const ctx = await b.newContext({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 1 });
      this.lockedPage = await ctx.newPage();
      await this.lockedPage.goto(`file://${this.lockedCopy()}`);
      await this.lockedPage.waitForSelector(".routemap button", { timeout: 30000 });
      return this.lockedPage;
    }
    if (this.page) return this.page;
    const page = await this.ensure();
    await page.goto(`file://${PROTO}`);
    await page.waitForSelector(".routemap button", { timeout: 30000 });
    return page;
  }

  /** 更新钉宽样式（复用同一 style 节点，避免堆积） */
  private async pinWidth(page: Page, width: number): Promise<void> {
    await page.evaluate((w) => {
      let st = document.getElementById("vis-width") as HTMLStyleElement | null;
      if (!st) {
        st = document.createElement("style");
        st.id = "vis-width";
        document.head.appendChild(st);
      }
      st.textContent = `.bwin .vp{width:${w}px !important;max-width:${w}px !important;}`;
    }, width);
  }

  private lockedPath = "";

  private lockedCopy(): string {
    if (!this.lockedPath) {
      this.lockedPath = path.join(OUT, "proto-locked.html");
      mkdirSync(OUT, { recursive: true });
      const src = readFileSync(PROTO, "utf8");
      const absAssets = path.join(path.dirname(PROTO), "assets");
      writeFileSync(
        this.lockedPath,
        // 副本不在原型目录内：相对资源路径 assets/ 需改写为绝对 file:// 路径，否则海报等全部加载失败
        src
          .replace("const [ep,setEp]=useState(62);", "const [ep,setEp]=useState(70);")
          .replaceAll("assets/", `file://${absAssets}/`),
      );
    }
    return this.lockedPath;
  }

  async shot(routeKey: string, width: number, locked = false): Promise<Buffer> {
    const cacheFile = path.join(OUT, `proto-${routeKey}-${width}${locked ? "-locked" : ""}.png`);
    if (existsSync(cacheFile)) return readFileSync(cacheFile);
    const page = await this.load(locked);
    await this.pinWidth(page, width);
    const info = ROUTES.find((r) => r.key === routeKey)!;
    if (routeKey !== "home") {
      // 路由切换会重挂载对应页面组件（Board 按 route 渲染），状态即回到默认
      await page.click(`.routemap button:has-text("${info.protoBtn}")`);
    } else {
      await page.click('.routemap button:has-text("首页")');
    }
    await page
      .waitForLoadState("networkidle", { timeout: 4000 })
      .catch(() => {});
    await page.waitForTimeout(700);
    await page.evaluate(async () => {
      const imgs = Array.from(document.querySelectorAll("img"));
      await Promise.all(
        imgs.map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise((res) => {
                img.onload = () => res(null);
                img.onerror = () => res(null);
              }),
        ),
      );
    });
    await page.locator(".bwin .vp").screenshot({ path: cacheFile });
    return readFileSync(cacheFile);
  }

  async interactShot(
    routeKey: string,
    width: number,
    seq: string,
    actions: (page: Page) => Promise<void>,
    locked = false,
  ): Promise<Buffer> {
    const cacheFile = path.join(OUT, `proto-i-${routeKey}-${width}-${seq}${locked ? "-locked" : ""}.png`);
    if (existsSync(cacheFile)) return readFileSync(cacheFile);
    console.error(`[proto.i] ${seq} begin`);
    const page = await this.load(locked);
    await this.pinWidth(page, width);
    const info = ROUTES.find((r) => r.key === routeKey)!;
    if (locked) {
      // 锁定副本是新加载的页面（初始路由=首页）：直接进播放页路由即可
      await page.click('.routemap button:has-text("播放页")', { timeout: 10000 });
      await page.waitForTimeout(600);
    } else {
      // 先回首页再进目标路由：强制 Board 重挂载目标页组件（清除上一次交互的弹层状态）
      await page.click('.routemap button:has-text("首页")', { timeout: 10000 });
      await page.waitForTimeout(200);
      if (routeKey !== "home") {
        await page.click(`.routemap button:has-text("${info.protoBtn}")`, { timeout: 10000 });
      }
    }
    await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(600);
    console.error(`[proto.i] ${seq} ready, acting`);
    await actions(page);
    void locked;
    console.error(`[proto.i] ${seq} acted`);
    await page.waitForTimeout(400);
    // 交互可能触发 Playwright 的滚动入视（如宽屏操作行在文档下方）；截图前复位滚动
    await this.resetScroll(page);
    await page.waitForTimeout(120);
    await page.locator(".bwin .vp").screenshot({ path: cacheFile });
    console.error(`[proto.i] ${seq} done`);
    return readFileSync(cacheFile);
  }

  private async resetScroll(page: Page): Promise<void> {
    await page
      .evaluate(() => {
        window.scrollTo(0, 0);
        document.querySelectorAll("*").forEach((el) => {
          const h = el as HTMLElement;
          h.scrollTop = 0;
          h.scrollLeft = 0;
        });
      })
      .catch(() => {});
  }

  async close(): Promise<void> {
    await this.ctx?.close();
    this.page = null;
  }
}

/** 应用会话：单页面复用，改视口宽度 + 导航 */
export class AppSession {
  private page: Page | null = null;
  private ctx: BrowserContext | null = null;

  async ensure(): Promise<Page> {
    if (this.page) return this.page;
    const base = process.env.MINGDRAMA_BASE_URL ?? "http://127.0.0.1:3111";
    const b = await getBrowser();
    this.ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, colorScheme: "dark" });
    let res: Awaited<ReturnType<typeof this.ctx.request.post>> | null = null;
    for (let i = 0; i < 3; i++) {
      res = await this.ctx.request.post(`${base}/api/auth/login`, {
        data: { username: "aming", password: "ming-drama-admin" },
      });
      if (res.ok()) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    if (!res!.ok()) throw new Error(`视觉测试登录失败: ${res!.status()}`);
    // 预热：拉一次登录页并预取其 CSS（避免服务器冷启动下首屏样式竞态）
    try {
      const html = await (await this.ctx.request.get(`${base}/login`)).text();
      const m = html.match(/href="(\/_next\/static\/[^"]+\.css)"/);
      if (m) await this.ctx.request.get(`${base}${m[1]}`);
    } catch {
      /* 预热失败不阻塞 */
    }
    this.page = await this.ctx.newPage();
    return this.page;
  }

  private async nav(path: string, width?: number): Promise<Page> {
    const page = await this.ensure();
    // 先切好目标视口再导航与预滚动：预滚动的触发范围、懒加载阈值都与视口宽度相关
    await page.setViewportSize({ width: width ?? 1280, height: 800 });
    await page.goto(`${process.env.MINGDRAMA_BASE_URL ?? "http://127.0.0.1:3111"}${path}`, { timeout: 20000 });
    // 等样式生效；冷启动下首帧可能未带样式 → reload 一次重试
    const healthy = () =>
      page
        .waitForFunction(
          () => {
            const app = document.querySelector(".app");
            // 样式已加载 且 不处于 Next 客户端错误页（瞬态 chunk 失败时出现）
            const styledApp = Boolean(app && getComputedStyle(app).position === "relative");
            const errText = document.body?.innerText ?? "";
            const errPage = errText.includes("This page couldn") || errText.includes("This page could not");
            return styledApp && !errPage;
          },
          undefined,
          { timeout: 8000 },
        )
        .then(() => true)
        .catch(() => false);
    if (!(await healthy())) {
      await page.reload({ timeout: 20000 }).catch(() => {});
      await healthy();
    }
    await page.waitForTimeout(1400);
    await page.evaluate(async () => {
      // 懒加载图片（PosterImg loading=lazy）：先纵向滚动一遍触发加载，再等所有 img complete。
      // 4s 兜底：横向滚动容器内接近视口外的懒图可能永不加载，不能让 evaluate 挂死。
      const sc = document.querySelector(".body") ?? document.scrollingElement;
      if (sc) {
        const step = 600;
        for (let y = 0; y <= sc.scrollHeight; y += step) {
          sc.scrollTop = y;
          await new Promise((r) => setTimeout(r, 40));
        }
        sc.scrollTop = 0;
      }
      const imgs = Array.from(document.querySelectorAll("img")).filter(
        // display:none 等不可见图不会参与懒加载，也不出现在截图里，等待只会白耗兜底时长
        (img) => img.getClientRects().length > 0,
      );
      await Promise.all(
        imgs.map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise((res) => {
                const t = setTimeout(res, 4000);
                img.addEventListener("load", () => { clearTimeout(t); res(null); }, { once: true });
                img.addEventListener("error", () => { clearTimeout(t); res(null); }, { once: true });
              }),
        ),
      );
    });
    return page;
  }

  async shot(routeKey: string, width: number): Promise<Buffer> {
    const cacheFile = path.join(OUT, `app-${routeKey}-${width}.png`);
    if (existsSync(cacheFile) && process.env.VIS_CACHE_APP === "1") return readFileSync(cacheFile);
    const info = ROUTES.find((r) => r.key === routeKey)!;
    const page = await this.nav(info.path, width);
    await this.resetScroll(page);
    await page.waitForTimeout(500);
    // 瞬态 chunk 失败会渲染错误页：截图后校验，命中则重载重拍
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.screenshot({ path: cacheFile });
      const bad = await page
        .evaluate(() => (document.body.innerText || "").includes("This page couldn"))
        .catch(() => false);
      if (!bad) break;
      await page.reload({ timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(1500);
      await this.resetScroll(page);
    }
    return readFileSync(cacheFile);
  }

  private async resetScroll(page: Page): Promise<void> {
    // 视口切换后清除各滚动容器残留的 scrollTop（布局切换会保留滚动位置）
    await page
      .evaluate(() => {
        const found: string[] = [];
        window.scrollTo(0, 0);
        document.querySelectorAll("*").forEach((el) => {
          const h = el as HTMLElement;
          if (h.scrollTop > 0 || h.scrollLeft > 0) {
            found.push(`${h.className.toString().slice(0, 30)}: t=${h.scrollTop} l=${h.scrollLeft}`);
          }
          h.scrollTop = 0;
          h.scrollLeft = 0;
        });
        if (found.length) console.error(`[resetScroll] non-zero before: ${found.join("; ")}`);
      })
      .catch(() => {});
  }

  async interactShot(
    routeKey: string,
    width: number,
    seq: string,
    actions: (page: Page) => Promise<void>,
  ): Promise<Buffer> {
    const cacheFile = path.join(OUT, `app-i-${routeKey}-${width}-${seq}.png`);
    if (existsSync(cacheFile) && process.env.VIS_CACHE_APP === "1") return readFileSync(cacheFile);
    const info = ROUTES.find((r) => r.key === routeKey)!;
    const page = await this.nav(info.path, width);
    await this.resetScroll(page);
    await actions(page);
    await page.waitForTimeout(400);
    // 交互可能触发 Playwright 的滚动入视；截图前再复位一次
    await this.resetScroll(page);
    await page.waitForTimeout(120);
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.screenshot({ path: cacheFile });
      const bad = await page
        .evaluate(() => (document.body.innerText || "").includes("This page couldn"))
        .catch(() => false);
      if (!bad) break;
      await page.reload({ timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(1500);
      await this.resetScroll(page);
      await actions(page).catch(() => {});
    }
    return readFileSync(cacheFile);
  }

  async close(): Promise<void> {
    await this.ctx?.close();
    this.page = null;
  }
}

export interface DiffResult {
  ratio: number;
  diffPixels: number;
  total: number;
}

function cropTo(png: PNG, width: number, height: number): PNG {
  const w = Math.min(png.width, width);
  const h = Math.min(png.height, height);
  if (png.width === width && png.height === height) return png;
  const out = new PNG({ width, height });
  for (let y = 0; y < h; y++) {
    const srcStart = png.width * y * 4;
    const dstStart = width * y * 4;
    png.data.copy(out.data, dstStart, srcStart, srcStart + w * 4);
  }
  return out;
}

export function compareBuffers(
  a: Buffer,
  b: Buffer,
  masks: { x: number; y: number; w: number; h: number }[] = [],
): DiffResult {
  const pa0 = PNG.sync.read(a);
  const pb0 = PNG.sync.read(b);
  const width = Math.min(pa0.width, pb0.width);
  const height = Math.min(pa0.height, pb0.height);
  const pa = cropTo(pa0, width, height);
  const pb = cropTo(pb0, width, height);
  for (const png of [pa, pb]) {
    for (const m of masks) {
      const x0 = Math.max(0, Math.min(m.x, width - 1));
      const y0 = Math.max(0, Math.min(m.y, height - 1));
      const x1 = Math.min(width - 1, m.x + m.w - 1);
      const y1 = Math.min(height - 1, m.y + m.h - 1);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const idx = (png.width * y + x) * 4;
          png.data[idx] = 255;
          png.data[idx + 1] = 0;
          png.data[idx + 2] = 255;
        }
      }
    }
  }
  const diff = new PNG({ width, height });
  const differing = pixelmatch(pa.data, pb.data, diff.data, width, height, {
    threshold: 0.12,
    includeAA: false,
    alpha: 0,
  });
  const total = width * height;
  return { ratio: differing / total, diffPixels: differing, total };
}

export function saveDiffImage(name: string, a: Buffer, b: Buffer): void {
  mkdirSync(OUT, { recursive: true });
  const pa0 = PNG.sync.read(a);
  const pb0 = PNG.sync.read(b);
  const width = Math.min(pa0.width, pb0.width);
  const height = Math.min(pa0.height, pb0.height);
  const pa = cropTo(pa0, width, height);
  const pb = cropTo(pb0, width, height);
  const diff = new PNG({ width, height });
  pixelmatch(pa.data, pb.data, diff.data, width, height, { threshold: 0.12, includeAA: false });
  writeFileSync(path.join(OUT, `diff-${name}.png`), PNG.sync.write(diff));
}

export function ensureOutDir(): void {
  mkdirSync(OUT, { recursive: true });
}
