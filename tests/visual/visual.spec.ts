import { expect, test } from "@playwright/test";
import {
  WIDTHS,
  ROUTES,
  MASKS,
  ensureOutDir,
  ProtoSession,
  AppSession,
  compareBuffers,
  saveDiffImage,
} from "./harness";

/**
 * 视觉对照测试：
 *  - 12 路由 × 3 宽度（1280/820/390）默认态逐像素比对，差异 ≤ 2%；
 *  - ≥10 个原型可点达的交互态逐像素比对；
 *  - 760px 显示底部 Tab+页头（无侧栏），761px 相反。
 * 掩码登记见 docs/ui-deltas.md（新增控件入口/静态文案差）。
 */

const THRESHOLD = 0.02;

const proto = new ProtoSession();
const app = new AppSession();

test.beforeAll(async () => {
  ensureOutDir();
});

test.afterAll(async () => {
  await proto.close();
  await app.close();
});

test("36 个默认态逐像素比对（差异 ≤2%）", async () => {
  test.setTimeout(1_200_000);
  const results: string[] = [];
  for (const width of WIDTHS) {
    for (const r of ROUTES) {
      const p = await proto.shot(r.key, width);
      const a = await app.shot(r.key, width);
      const masks = MASKS[`${r.key}-${width}`] ?? [];
      const { ratio, diffPixels, total } = compareBuffers(p, a, masks);
      const ok = ratio <= THRESHOLD;
      results.push(
        `${r.key}@${width}: ${(ratio * 100).toFixed(2)}% (${diffPixels}/${total}) ${ok ? "PASS" : "FAIL"}`,
      );
      if (!ok) saveDiffImage(`${r.key}-${width}`, p, a);
      expect.soft(ok, `${r.key}@${width} 差异 ${(ratio * 100).toFixed(2)}%`).toBe(true);
    }
  }
  console.log("\n=== 默认态 ===\n" + results.join("\n"));
});

/** 原型可点达的交互态（≥10）：两侧行相同操作后比对 */

/** 选集交互（应用与原型同构）：点「选择」进入选择模式，按住从 from 格滑到 to 格画一段 */
async function dragSelectEps(p: import("@playwright/test").Page, scope: string, from: string, to: string) {
  const pre = scope ? scope + " " : "";
  await p.click(`${pre}.rangebar .chip:has-text("选择")`);
  const a = p.locator(`${pre}.epgrid [data-ep="${from}"]`);
  const b = p.locator(`${pre}.epgrid [data-ep="${to}"]`);
  await a.scrollIntoViewIfNeeded();
  const ba = (await a.boundingBox())!;
  const bb = (await b.boundingBox())!;
  await p.mouse.move(ba.x + ba.width / 2, ba.y + ba.height / 2);
  await p.mouse.down();
  // 途经中间格逐帧滑动：实现按 [起点,当前] 整段重画，最终 58–60 三格全亮
  await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2, { steps: 6 });
  await p.mouse.up();
}

const INTERACTIONS: {
  seq: string;
  route: string;
  width: number;
  proto: (page: import("@playwright/test").Page) => Promise<void>;
  app: (page: import("@playwright/test").Page) => Promise<void>;
  locked?: boolean;
}[] = [
  {
    seq: "home-hero-switch",
    route: "home",
    width: 1280,
    proto: async (p) => p.click(".bwin .vp .hero .thumbs .th >> nth=1"),
    app: async (p) => p.click(".hero .thumbs .th >> nth=1"),
  },
  {
    seq: "play-sheet",
    route: "play",
    width: 390,
    proto: async (p) => p.click('.pvrail button:has-text("选集")'),
    app: async (p) => p.click('.pvrail button:has-text("选集")'),
  },
  {
    seq: "play-speed",
    route: "play",
    width: 390,
    proto: async (p) => p.click('.pvrail button:has-text("1.0×")'),
    app: async (p) => p.click('.pvrail button:has-text("1.0×")'),
  },
  {
    seq: "play-quality",
    route: "play",
    width: 390,
    proto: async (p) => p.click('.pvrail button:has-text("自动")'),
    app: async (p) => p.click('.pvrail button:has-text("自动")'),
  },
  {
    // 锁定集失败态：原型侧用同一文件的派生副本（初始 ep=70，sid=2 未更新区间）
    seq: "play-locked",
    route: "play",
    width: 390,
    locked: true,
    proto: async () => {},
    app: async (p) => {
      await p.goto(`${process.env.MINGDRAMA_BASE_URL ?? "http://127.0.0.1:3111"}/play/2/70`);
      await p.waitForTimeout(1500);
    },
  },
  {
    seq: "browse-cat",
    route: "browse",
    width: 820,
    proto: async (p) => p.click('.frow .chip:has-text("漫剧")'),
    app: async (p) => p.click('.frow .chip:has-text("漫剧")'),
  },
  {
    seq: "browse-rank-new",
    route: "browse",
    width: 820,
    proto: async (p) => {
      await p.click('.frow .chip:has-text("榜单")');
      await p.click('.frow .chip:has-text("新剧榜")');
    },
    app: async (p) => {
      await p.click('.frow .chip:has-text("榜单")');
      await p.click('.frow .chip:has-text("新剧榜")');
    },
  },
  {
    seq: "search-suggest",
    route: "search",
    width: 390,
    proto: async (p) => p.fill(".sbig input", "闪"),
    app: async (p) => p.fill(".sbig input", "闪"),
  },
  {
    seq: "search-results",
    route: "search",
    width: 390,
    proto: async (p) => {
      await p.fill(".sbig input", "闪婚");
      await p.click('.sbig button:has-text("搜索")');
    },
    app: async (p) => {
      await p.fill(".sbig input", "闪婚");
      await p.click('.sbig button:has-text("搜索")');
    },
  },
  {
    // 收藏按钮切换：两侧标签同样在 收藏↔已收藏 间切换（应用侧写服务端个人数据）
    // visible=true：原型 DOM 同时含窄屏(隐藏)与宽屏两套操作行，只点可见那套
    seq: "series-fav",
    route: "series",
    width: 1280,
    // 宽屏操作行是 .btns（.rowbtns 属窄屏行，宽屏下不可见）；visible=true 排除原型窄屏副本。
    // 两侧点击都弹 toast，等其消失后再截屏
    proto: async (p) => {
      await p.click('.btns button:has-text("已收藏") >> visible=true');
      await p.waitForTimeout(2200);
    },
    app: async (p) => {
      await p.click('.btns button:has-text("已收藏") >> visible=true');
      await p.waitForTimeout(2200);
    },
  },
  {
    // 选集模式：进「选择」后按住 58 滑到 60 画一段（剧 2 更新到 62 集，58–60 两侧均可选）；
    // 原型钉到主视口 .bwin .vp——主视口下方的手机快照里也有一份详情页网格，不参与操作
    seq: "series-range",
    route: "series",
    width: 1280,
    proto: (p) => dragSelectEps(p, ".bwin .vp", "58", "60"),
    app: (p) => dragSelectEps(p, "", "58", "60"),
  },
  {
    // 简介展开/收起：两侧点击同一段简介文本完成切换（clamp ↔ 全文；原型宽/窄布局各有一段，共享同一展开状态）
    seq: "series-desc",
    route: "series",
    width: 1280,
    proto: async (p) => p.click(".desc >> visible=true >> nth=0"),
    app: async (p) => {
      // 原型侧重挂载后收藏态自动复位为已收藏；应用侧收藏写服务端（series-fav 已取消），先恢复一致
      const un = p.locator('.btns button:text-is("收藏") >> visible=true');
      if (await un.isVisible().catch(() => false)) {
        await un.click();
        await p.waitForTimeout(2200);
      }
      await p.click(".desc >> nth=0");
    },
  },
  {
    seq: "history-filter",
    route: "history",
    width: 1280,
    proto: async (p) => p.click('.frow .chip:has-text("未看完")'),
    app: async (p) => p.click('.frow .chip:has-text("未看完")'),
  },
  {
    // 两侧高亮都移动到「深色」chip；应用本就处于深色主题，无整页视觉变化
    seq: "settings-theme-chip",
    route: "settings",
    width: 390,
    proto: async (p) => p.click('.setrow .chip:has-text("深色")'),
    app: async (p) => p.click('.setrow .chip:has-text("深色")'),
  },
  {
    // 内置来源「西饭」chip：两侧点击后同样在 开↔关 之间切换（应用侧经系统配置接口）
    seq: "admin-source-chip",
    route: "admin",
    width: 1280,
    proto: async (p) => p.click('.setrow .chip:has-text("西饭")'),
    app: async (p) => {
      await p.click('.setrow .chip:has-text("西饭")');
      // 等应用侧 toast 消失后再截图（toast 为新增元素，登记于 ui-deltas）
      await p.waitForTimeout(1900);
    },
  },
];

test("15 个交互态逐像素比对", async () => {
  test.setTimeout(1_200_000);
  const results: string[] = [];
  for (const it of INTERACTIONS) {
    const t0 = Date.now();
    const p = await proto.interactShot(it.route, it.width, it.seq, it.proto, it.locked ?? false);
    const mid = Date.now();
    const a = await app.interactShot(it.route, it.width, it.seq, it.app);
    console.log(`[timing] ${it.seq}: proto=${mid - t0}ms app=${Date.now() - mid}ms`);
    const masks = MASKS[`${it.route}-${it.width}`] ?? [];
    const { ratio, diffPixels, total } = compareBuffers(p, a, masks);
    const ok = ratio <= THRESHOLD;
    results.push(
      `${it.seq}@${it.width}: ${(ratio * 100).toFixed(2)}% (${diffPixels}/${total}) ${ok ? "PASS" : "FAIL"}`,
    );
    if (!ok) saveDiffImage(`i-${it.seq}-${it.width}`, p, a);
    expect.soft(ok, `${it.seq}@${it.width} 差异 ${(ratio * 100).toFixed(2)}%`).toBe(true);
  }
  console.log("\n=== 交互态 ===\n" + results.join("\n"));
});

test("760px 显示底部 Tab 与顶部页头、无侧栏；761px 相反", async ({ browser: b }) => {
  test.setTimeout(120_000);
  const base = process.env.MINGDRAMA_BASE_URL ?? "http://127.0.0.1:3111";
  const mk = async (w: number) => {
    const ctx = await b.newContext({ viewport: { width: w, height: 800 }, colorScheme: "dark" });
    const page = await ctx.newPage();
    await page.goto(`${base}/login`);
    await page.fill(".lcard input >> nth=0", "aming");
    await page.fill(".lcard input[type=password]", "ming-drama-admin");
    await page.click(".btnin");
    // 等登录跳转完成并渲染壳层（确定性等待，避免竞态）
    await page.waitForURL(`${base}/`, { timeout: 15000 });
    await page.waitForSelector(".app", { timeout: 10000 });
    await page.waitForTimeout(600);
    return { ctx, page };
  };
  const narrow = await mk(760);
  expect(await narrow.page.locator(".tabbar").isVisible()).toBe(true);
  expect(await narrow.page.locator(".mhead").isVisible()).toBe(true);
  expect(await narrow.page.locator(".side").isVisible()).toBe(false);
  const wide = await mk(761);
  expect(await wide.page.locator(".tabbar").isVisible()).toBe(false);
  expect(await wide.page.locator(".mhead").isVisible()).toBe(false);
  expect(await wide.page.locator(".side").isVisible()).toBe(true);
  await narrow.ctx.close();
  await wide.ctx.close();
});
