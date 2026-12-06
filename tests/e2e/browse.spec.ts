import { expect, test, type Page } from "@playwright/test";

/**
 * 找剧页筛选（design.md §5.3；decisions #58）：
 *  - 顶部一级来源页签（.srctabs）与页首「打开官网」外链，无「换一批」与假排序
 *  - 频道（真人/漫剧/AI/榜单）联动第二行（题材/榜单）与列表变化
 *  - 题材筛选按当前频道动态切换，各题材列表互不相同
 *  - 带 ?channel=real-drama&genre=... 打开找剧页时正确选中对应真实题材（回归点）
 *  - 详情接口按 ?source= 选来源（固定数据模式只有一个来源，多来源切换为手工验收）
 */

const BASE = process.env.MINGDRAMA_BASE_URL ?? "http://127.0.0.1:3111";

async function login(page: Page) {
  await page.goto(`${BASE}/login`);
  await page.fill(".lcard input >> nth=0", "aming");
  await page.fill(".lcard input[type=password]", "ming-drama-admin");
  await page.click(".btnin");
  await page.waitForURL(`${BASE}/`, { timeout: 15000 });
}

/** 找剧页筛选面板里，标签为 label 的那一行 */
const row = (page: Page, label: string) =>
  page.locator(".ftool .frow").filter({ has: page.locator(".fk", { hasText: label }) });

test.describe("找剧页筛选", () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test("频道、题材、榜单联动且列表随之变化", async ({ page }) => {
    await page.goto(`${BASE}/browse`);
    await expect(page.locator(".grid")).toHaveCSS("opacity", "1");
    // 频道保持原顺序展示，默认按 AI > 漫剧 > 真人 > 首项 落「AI」频道 +「全部」题材
    await expect(row(page, "频道").locator(".chip")).toHaveText(["真人", "漫剧", "AI", "榜单"]);
    await expect(row(page, "频道").locator(".chip.on")).toHaveText("AI");
    await expect(row(page, "题材").locator(".chip.on")).toHaveText("全部");
    // 无假排序与「换一批」
    await expect(page.locator(".ftool")).not.toContainText("换一批");
    await expect(page.locator(".ftool")).not.toContainText("排序");

    const aiAll = await page.locator(".grid .card").allInnerTexts();
    expect(aiAll.length).toBeGreaterThan(0);

    // AI 频道下点选具体题材：题材列表小于全部
    const resSweet = page.waitForResponse((r) =>
      decodeURIComponent(r.url()).includes("genre=甜宠"),
    );
    await row(page, "题材").locator(".chip", { hasText: /^甜宠$/ }).click();
    await resSweet;
    await expect(page.locator(".grid")).toHaveCSS("opacity", "1");
    const sweet = await page.locator(".grid .card").allInnerTexts();
    expect(sweet.length).toBeGreaterThan(0);
    expect(sweet.length).toBeLessThan(aiAll.length);

    // 切换到「漫剧」频道，题材行换为漫剧对应题材，列表与 AI 无交集
    const resComic = page.waitForResponse((r) =>
      decodeURIComponent(r.url()).includes("category=comic-drama"),
    );
    await row(page, "频道").locator(".chip", { hasText: /^漫剧$/ }).click();
    await resComic;
    await expect(page.locator(".grid")).toHaveCSS("opacity", "1");
    await expect(row(page, "频道").locator(".chip.on")).toHaveText("漫剧");
    await expect(row(page, "题材").locator(".chip.on")).toHaveText("全部");
    const comic = await page.locator(".grid .card").allInnerTexts();
    expect(comic.length).toBeGreaterThan(0);
    expect(comic.filter((t) => aiAll.includes(t))).toEqual([]);

    // 切换到「榜单」频道，第二行变为「榜单」并可切换「新剧榜」
    const resRank = page.waitForResponse((r) =>
      decodeURIComponent(r.url()).includes("category=rank"),
    );
    await row(page, "频道").locator(".chip", { hasText: /^榜单$/ }).click();
    await resRank;
    await expect(row(page, "榜单").locator(".chip.on")).toHaveText("热播总榜");

    const resNew = page.waitForResponse((r) =>
      decodeURIComponent(r.url()).includes("genre=new-drama"),
    );
    await row(page, "榜单").locator(".chip", { hasText: /^新剧榜$/ }).click();
    await resNew;
    await expect(row(page, "榜单").locator(".chip.on")).toHaveText("新剧榜");
  });

  test("URL 带频道与真实题材参数打开找剧页时正确选中，且首页不再渲染页尾低价值入口", async ({ page }) => {
    await page.goto(`${BASE}/`);
    await expect(page.locator(".body h3", { hasText: "热播短剧" })).toBeVisible();
    await expect(page.locator(".body h3", { hasText: "题材快捷" })).toHaveCount(0);
    await expect(page.locator(".body h3", { hasText: "随便看看" })).toHaveCount(0);

    const resGenre = page.waitForResponse((r) =>
      decodeURIComponent(r.url()).includes("genre=甜宠"),
    );
    await page.goto(`${BASE}/browse?channel=real-drama&genre=${encodeURIComponent("甜宠")}`);
    await resGenre;
    await expect(page.locator(".grid")).toHaveCSS("opacity", "1");
    await expect(row(page, "频道").locator(".chip.on")).toHaveText("真人");
    await expect(row(page, "题材").locator(".chip.on")).toHaveText("甜宠");
    await expect.poll(() => page.locator(".grid .card").count()).toBeGreaterThan(0);
  });

  test("顶部来源页签常驻展示，同栏含「打开官网」外链且不重复渲染页头", async ({ page }) => {
    await page.goto(`${BASE}/browse`);
    await expect(page.locator('.srctabs [role="tab"]')).toHaveText(["红果"]);
    await expect(page.locator('.srctabs [role="tab"].on')).toHaveText("红果");
    await expect(page.locator('.srcbar button:has-text("打开官网")')).toBeVisible();
    await expect(page.locator(".body h3", { hasText: "找剧" })).toHaveCount(0);
  });

  test("切题材与状态后进详情再返回，筛选状态保留（URL 双向同步）", async ({ page }) => {
    await page.goto(`${BASE}/browse`);
    await expect(page.locator(".grid")).toHaveCSS("opacity", "1");
    // 用户切题材/状态后地址栏同步精简参数（非站内跳转场景）
    await row(page, "题材").locator(".chip", { hasText: /^甜宠$/ }).click();
    await expect(page).toHaveURL(/genre=/);
    await row(page, "状态").locator(".chip", { hasText: /^完结$/ }).click();
    await expect(page).toHaveURL(/st=/);
    await expect(page.locator(".grid")).toHaveCSS("opacity", "1");
    // 进详情再返回：筛选状态保留（此前全部回默认红果第 1 页）
    await page.locator(".grid .card").first().click();
    await expect(page).toHaveURL(/\/series\//);
    await page.goBack();
    await expect(page).toHaveURL(/\/browse/);
    await expect(row(page, "题材").locator(".chip.on")).toHaveText("甜宠");
    await expect(row(page, "状态").locator(".chip.on")).toHaveText("完结");
    await expect(page.locator(".grid")).toHaveCSS("opacity", "1");
  });

  test("URL 带 page/st/channel 直开时正确恢复状态", async ({ page }) => {
    await page.goto(`${BASE}/browse?channel=rank&st=连载&page=2`);
    await expect(row(page, "频道").locator(".chip.on")).toHaveText("榜单");
    await expect(page.locator(".pgbar .pg.on")).toHaveText("2");
    await expect(row(page, "状态").locator(".chip.on")).toHaveText("连载");
    await expect(page.locator(".grid")).toHaveCSS("opacity", "1");
  });

  test("翻页状态经 URL 保留：进详情再返回页码不变，翻页后滚回顶部", async ({ page }) => {
    await page.goto(`${BASE}/browse?channel=real-drama&page=2`);
    await expect(page.locator(".pgbar .pg.on")).toHaveText("2");
    await expect(page.locator(".grid")).toHaveCSS("opacity", "1");
    // 进详情再返回：页码经 URL 保留（此前全部回红果第 1 页）
    await page.locator(".grid .card").first().click();
    await expect(page).toHaveURL(/\/series\//);
    await page.goBack();
    await expect(page.locator(".pgbar .pg.on")).toHaveText("2");
    // 从第 2 页点第 1 页：URL 同步（page=1 为默认省略）且滚动容器平滑回顶
    await expect(page.locator(".grid .card").first()).toBeVisible();
    await page.evaluate(() => document.querySelector(".body")?.scrollTo({ top: 400, behavior: "instant" }));
    await expect.poll(() => page.evaluate(() => document.querySelector(".body")?.scrollTop ?? 0)).toBeGreaterThan(50);
    await page.locator(".pgbar .pg", { hasText: /^1$/ }).click();
    await expect(page).toHaveURL(/\/browse\?channel=real-drama$/);
    await expect
      .poll(() => page.evaluate(() => document.querySelector(".body")?.scrollTop ?? 0), { timeout: 5000 })
      .toBeLessThan(20);
    await expect(page.locator(".pgbar .pg.on")).toHaveText("1");
  });

  test("分页器按真实总页数渲染：单页只显示 1，两页内容只显示 1/2 不多出第 3 页", async ({ page }) => {
    // 固定数据默认仅 1 页：分页器只渲染第 1 页且上下页均禁用
    await page.goto(`${BASE}/browse`);
    await expect(page.locator(".grid .card").first()).toBeVisible();
    await expect(page.locator('.pgbar .pg:not([aria-label])')).toHaveText(["1"]);
    await expect(page.locator('.pgbar .pg[aria-label="上一页"]')).toBeDisabled();
    await expect(page.locator('.pgbar .pg[aria-label="下一页"]')).toBeDisabled();

    // 模拟只有 2 页内容的真实上游：第 1 页与第 2 页均只显示 [1, 2]，绝不多出第 3 页
    const mkItem = (id: string, title: string) => ({
      id,
      source: "hongguo",
      title,
      cover: "",
      tags: ["甜宠"],
      status: "fin",
      updatedEps: 60,
      totalEps: 60,
      heat: "100万",
    });
    await page.route("**/api/catalog?*", async (route) => {
      const u = new URL(route.request().url());
      if (u.searchParams.get("category") !== "comic-drama") {
        await route.continue();
        return;
      }
      const p = Number(u.searchParams.get("page") ?? "1");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          source: "hongguo",
          page: p,
          hasMore: p < 2,
          totalPages: 2,
          items: [mkItem(`mock-${p}`, `双页测试剧第${p}页`)],
        }),
      });
    });

    await row(page, "频道").locator(".chip", { hasText: /^漫剧$/ }).click();
    await expect(page.locator(".grid .card").first()).toContainText("双页测试剧第1页");
    await expect(page.locator('.pgbar .pg:not([aria-label])')).toHaveText(["1", "2"]);
    await expect(page.locator('.pgbar .pg[aria-label="上一页"]')).toBeDisabled();
    await expect(page.locator('.pgbar .pg[aria-label="下一页"]')).toBeEnabled();

    await page.locator(".pgbar .pg", { hasText: /^2$/ }).click();
    await expect(page.locator(".grid .card").first()).toContainText("双页测试剧第2页");
    await expect(page.locator('.pgbar .pg:not([aria-label])')).toHaveText(["1", "2"]);
    await expect(page.locator(".pgbar .pg.on")).toHaveText("2");
    await expect(page.locator('.pgbar .pg[aria-label="上一页"]')).toBeEnabled();
    await expect(page.locator('.pgbar .pg[aria-label="下一页"]')).toBeDisabled();
  });

  test("切换未缓存频道时显示骨架屏而非半透明旧列表，切回已访问频道秒开不重复发请求", async ({ page }) => {
    await page.goto(`${BASE}/browse`);
    await expect(page.locator(".grid .card").first()).toBeVisible();

    let catalogHits = 0;
    let releaseComic!: () => void;
    const comicGate = new Promise<void>((r) => {
      releaseComic = r;
    });
    await page.route("**/api/catalog?*", async (route) => {
      catalogHits++;
      if (decodeURIComponent(route.request().url()).includes("category=comic-drama")) {
        await comicGate;
      }
      await route.continue();
    });

    // 切到未缓存的「漫剧」频道：立即切换为骨架屏，旧列表完全卸载不再响应悬停/点击
    await row(page, "频道").locator(".chip", { hasText: /^漫剧$/ }).click();
    await expect(page.locator(".grid-skel")).toBeVisible();
    await expect(page.locator(".grid")).toHaveCount(0);
    // 骨架海报扫光伪元素必须铺满整张封面（不能被 .card .cv::after 的 36% 底部黑渐变覆盖）
    const skelMetrics = await page.evaluate(() => {
      const cv = document.querySelector(".grid-skel .card .cv.skel")!;
      const cvRect = cv.getBoundingClientRect();
      const after = getComputedStyle(cv, "::after");
      return {
        cvHeight: cvRect.height,
        afterHeight: parseFloat(after.height),
        afterBg: after.backgroundImage,
      };
    });
    expect(Math.abs(skelMetrics.afterHeight - skelMetrics.cvHeight)).toBeLessThanOrEqual(2);
    expect(skelMetrics.afterBg).toContain("linear-gradient(105deg");

    releaseComic();
    await expect(page.locator(".grid .card").first()).toBeVisible();
    expect(catalogHits).toBe(1);

    // 切回已访问过的「AI」频道：命中前端共享缓存直接上屏，不发重复接口请求
    await row(page, "频道").locator(".chip", { hasText: /^AI$/ }).click();
    await expect(page.locator(".grid .card").first()).toBeVisible();
    await expect(page.locator(".grid-skel")).toHaveCount(0);
    expect(catalogHits).toBe(1);

    // 再切回「漫剧」同样零请求秒开
    await row(page, "频道").locator(".chip", { hasText: /^漫剧$/ }).click();
    await expect(page.locator(".grid .card").first()).toBeVisible();
    expect(catalogHits).toBe(1);
  });

  test("详情接口按 ?source= 选来源；来源不存在时明确报错", async ({ page }) => {
    const ok = await page.request.get(`${BASE}/api/series/2?source=hongguo`);
    expect(ok.status()).toBe(200);
    expect((await ok.json()).summary.id).toBe("2");
    const bad = await page.request.get(`${BASE}/api/series/2?source=no-such-source`);
    expect(bad.status()).toBe(503);
    expect((await bad.json()).error).toBe("NO_SOURCE");
  });

  test("首页桌面端 Hero 缩略图切换焦点、再次点击进详情且不随热播 Tab 抖动", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${BASE}/`);
    const hero = page.locator(".hero");
    await expect(hero).toBeVisible();
    // 热播短剧保持 真人/最新/漫剧/AI 顺序，默认选中 AI；Hero 跟随默认频道前 5 部（固定数据 AI 剧 2 部：云端求生指南、AI 恋人的第七天）
    await expect(page.locator(".sechead .tabs button")).toHaveText(["真人", "最新", "漫剧", "AI"]);
    await expect(page.locator(".sechead .tabs button.on")).toHaveText("AI");
    await expect(hero.locator("h2")).toHaveText("云端求生指南");
    await expect(hero.locator(".thumbs .th")).toHaveCount(2);
    await expect(hero.locator(".thumbs .th").first()).toHaveClass(/\bon\b/);
    await expect(hero.locator(".thumbs")).not.toContainText("播放中");
    await expect(hero.locator(".in .btns")).toHaveCount(1);

    // 点击未选中的第 2 张缩略图：切换焦点剧并停留在首页
    await hero.locator(".thumbs .th").nth(1).click();
    await expect(page).toHaveURL(`${BASE}/`);
    await expect(hero.locator("h2")).toHaveText("AI 恋人的第七天");
    await expect(hero.locator(".thumbs .th").nth(1)).toHaveClass(/\bon\b/);

    // 缩略图左右箭头循环切换上一部/下一部
    await hero.locator('.thumbs .thnav[aria-label="上一部"]').click();
    await expect(hero.locator("h2")).toHaveText("云端求生指南");
    await hero.locator('.thumbs .thnav[aria-label="上一部"]').click();
    await expect(hero.locator("h2")).toHaveText("AI 恋人的第七天");
    await hero.locator('.thumbs .thnav[aria-label="下一部"]').click();
    await expect(hero.locator("h2")).toHaveText("云端求生指南");

    // 切换下方「热播短剧」Tab 不污染顶部 Hero 焦点
    const resComic = page.waitForResponse((r) => r.url().includes("category=comic-drama"));
    await page.locator('.sechead .tabs button:has-text("漫剧")').click();
    await resComic;
    await expect(hero.locator("h2")).toHaveText("云端求生指南");
    await expect(hero.locator(".thumbs .th")).toHaveCount(2);

    // 再次点击当前已选中的缩略图：跳转该剧详情页（而非播放页）
    await hero.locator(".thumbs .th.on").click();
    await expect(page).toHaveURL(`${BASE}/series/7`);
  });

  test("PWA 独立窗口安全区：顶部状态栏与底部 Home 条不遮挡页头、返回钮、底栏与播放控件", async ({ page }) => {
    const injectSafeArea = () =>
      page.evaluate(() => {
        document.documentElement.style.setProperty("--sat", "59px");
        document.documentElement.style.setProperty("--sab", "34px");
      });

    // 窄屏形态（手机 PWA 独立窗口）
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/`);
    await expect(page.locator(".mhead")).toBeVisible();
    await injectSafeArea();

    const homeMetrics = await page.evaluate(() => {
      const mhead = document.querySelector(".mhead")!;
      const logo = document.querySelector(".mhead .mlogo")!;
      const tabbar = document.querySelector(".tabbar")!;
      const tabBtn = document.querySelector(".tabbar button")!;
      return {
        mheadPadTop: parseFloat(getComputedStyle(mhead).paddingTop),
        logoTop: logo.getBoundingClientRect().top,
        tabPadBottom: parseFloat(getComputedStyle(tabbar).paddingBottom),
        tabBtnPadBottom: parseFloat(getComputedStyle(tabBtn).paddingBottom),
        tabbarBottom: tabbar.getBoundingClientRect().bottom,
        viewportHeight: window.innerHeight,
      };
    });
    expect(homeMetrics.mheadPadTop).toBe(69);
    expect(homeMetrics.logoTop).toBeGreaterThanOrEqual(69);
    // 底栏贴底：不叠加完整 34px 避免出现底部大空隙，由按钮自身 padding-bottom 保留紧凑 16px 避让 Home 条
    expect(homeMetrics.tabPadBottom).toBe(0);
    expect(homeMetrics.tabBtnPadBottom).toBe(16);
    expect(Math.abs(homeMetrics.tabbarBottom - homeMetrics.viewportHeight)).toBeLessThanOrEqual(1);

    // 详情页海报返回钮避让顶部状态栏
    await page.goto(`${BASE}/series/2`);
    await expect(page.locator(".mhero .dback")).toBeVisible();
    await injectSafeArea();
    const dbackTop = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.querySelector(".mhero .dback")!).top),
    );
    expect(dbackTop).toBe(69);

    // 播放页顶栏与底栏避让上下安全区
    await page.goto(`${BASE}/play/2/62`);
    await expect(page.locator(".pvtop")).toBeVisible();
    await injectSafeArea();
    const playMetrics = await page.evaluate(() => ({
      pvtopPadTop: parseFloat(getComputedStyle(document.querySelector(".pvtop")!).paddingTop),
      pvfootPadBottom: parseFloat(getComputedStyle(document.querySelector(".pvfoot")!).paddingBottom),
    }));
    expect(playMetrics.pvtopPadTop).toBe(69);
    expect(playMetrics.pvfootPadBottom).toBe(34);

    // 宽屏形态（iPad / 横屏 PWA）：侧栏与内容区避让安全区
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(`${BASE}/browse`);
    await expect(page.locator(".side")).toBeVisible();
    await injectSafeArea();
    const wideMetrics = await page.evaluate(() => ({
      sidePadTop: parseFloat(getComputedStyle(document.querySelector(".side")!).paddingTop),
      sidePadBottom: parseFloat(getComputedStyle(document.querySelector(".side")!).paddingBottom),
      bodyPadTop: parseFloat(getComputedStyle(document.querySelector(".body")!).paddingTop),
    }));
    expect(wideMetrics.sidePadTop).toBe(73);
    expect(wideMetrics.sidePadBottom).toBe(48);
    expect(wideMetrics.bodyPadTop).toBe(59);

    // 确认不再输出会导致 iOS WKWebView 整体上移并裁切底部 ~60pt 的 black-translucent 状态栏元标签
    const statusBarMeta = await page.evaluate(
      () => document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.getAttribute("content") ?? null,
    );
    expect(statusBarMeta).not.toBe("black-translucent");
  });

  test("找剧页滚动后进详情再返回恢复滚动位置，点一级导航重新进入回顶部", async ({ page }, testInfo) => {
    const isMobile = testInfo.project.name === "mobile";
    // 准备 24 部剧集保证宽/窄屏都有充足纵向滚动距离
    const mockItems = Array.from({ length: 24 }, (_, idx) => ({
      id: idx === 12 ? "2" : String(100 + idx),
      source: "hongguo",
      title: `滚动恢复测试剧 ${idx + 1}`,
      cover: "/test-assets/posters/p02_chongsheng.jpg",
      tags: ["甜宠"],
      status: "fin",
      updatedEps: 60,
      totalEps: 60,
      heat: "1200万",
    }));
    await page.route("**/api/catalog?*", async (route) => {
      const u = new URL(route.request().url());
      if (u.searchParams.get("category") !== "real-drama") {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          source: "hongguo",
          page: 1,
          hasMore: false,
          totalPages: 1,
          items: mockItems,
        }),
      });
    });

    await page.goto(`${BASE}/browse?channel=real-drama`);
    await expect(page.locator(".grid .card")).toHaveCount(24);

    // 滚动到 420px 并等 scroll 事件落盘
    const scrolled = await page.evaluate(() => {
      const body = document.querySelector<HTMLElement>(".body")!;
      body.scrollTop = 420;
      body.dispatchEvent(new Event("scroll"));
      return body.scrollTop;
    });
    expect(scrolled).toBeGreaterThanOrEqual(350);

    // 点击卡片进入详情页，再用页内返回钮回到找剧页。
    // 点卡前 Playwright 可能自动滚动使目标卡可见，应用按「离开前最后位置」记忆，
    // 因此先把卡滚入视口等快照落盘，再以点击前一刻的实际 scrollTop 为恢复期望值
    const card13 = page.locator(".grid .card", { hasText: "滚动恢复测试剧 13" });
    await card13.scrollIntoViewIfNeeded();
    await page.waitForTimeout(100);
    const expected = await page.evaluate(() => document.querySelector<HTMLElement>(".body")?.scrollTop ?? 0);
    await card13.click();
    await expect(page).toHaveURL(/\/series\/2$/);
    await page.locator(isMobile ? ".mhero .dback" : ".dtback").click();
    await expect(page).toHaveURL(/\/browse\?channel=real-drama$/);
    await expect(page.locator(".grid .card")).toHaveCount(24);

    // 滚动位置应恢复到离开时的位置
    await expect
      .poll(() => page.evaluate(() => document.querySelector<HTMLElement>(".body")?.scrollTop ?? 0))
      .toBeGreaterThanOrEqual(expected - 4);
    const restored = await page.evaluate(() => document.querySelector<HTMLElement>(".body")?.scrollTop ?? 0);
    expect(Math.abs(restored - expected)).toBeLessThanOrEqual(4);

    // 通过一级导航切到「首页」再点「找剧」，应从顶部 0 开始
    const navScope = isMobile ? ".tabbar" : ".side .nav";
    await page.locator(`${navScope} button`, { hasText: "首页" }).click();
    await expect(page).toHaveURL(`${BASE}/`);
    await page.locator(`${navScope} button`, { hasText: "找剧" }).click();
    await expect(page).toHaveURL(/\/browse$/);
    await expect(page.locator(".grid .card").first()).toBeVisible();
    const afterNavTop = await page.evaluate(() => document.querySelector<HTMLElement>(".body")?.scrollTop ?? 0);
    expect(afterNavTop).toBe(0);
  });

  test("首页滚动后进详情再返回恢复滚动位置，切导航重进回顶部", async ({ page }, testInfo) => {
    const isMobile = testInfo.project.name === "mobile";
    const mockItems = Array.from({ length: 24 }, (_, idx) => ({
      id: idx === 12 ? "2" : String(200 + idx),
      source: "hongguo",
      title: `首页滚动恢复测试剧 ${idx + 1}`,
      cover: "/test-assets/posters/p02_chongsheng.jpg",
      tags: ["甜宠"],
      status: "fin",
      updatedEps: 60,
      totalEps: 60,
      heat: "1500万",
    }));
    await page.route("**/api/catalog?*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          source: "hongguo",
          page: 1,
          hasMore: false,
          totalPages: 1,
          items: mockItems,
        }),
      });
    });

    await page.goto(`${BASE}/`);
    await expect(page.locator(".grid .card")).toHaveCount(24);

    const scrolled = await page.evaluate(() => {
      const body = document.querySelector<HTMLElement>(".body")!;
      body.scrollTop = 420;
      body.dispatchEvent(new Event("scroll"));
      return body.scrollTop;
    });
    expect(scrolled).toBeGreaterThanOrEqual(350);

    // 点卡前 Playwright 可能自动滚动使目标卡可见，应用按「离开前最后位置」记忆，
    // 因此先把卡滚入视口等快照落盘，再以点击前一刻的实际 scrollTop 为恢复期望值
    const card13 = page.locator(".grid .card", { hasText: "首页滚动恢复测试剧 13" });
    await card13.scrollIntoViewIfNeeded();
    await page.waitForTimeout(100);
    const expected = await page.evaluate(() => document.querySelector<HTMLElement>(".body")?.scrollTop ?? 0);
    await card13.click();
    await expect(page).toHaveURL(/\/series\/2$/);
    await page.locator(isMobile ? ".mhero .dback" : ".dtback").click();
    await expect(page).toHaveURL(`${BASE}/`);
    await expect(page.locator(".grid .card")).toHaveCount(24);

    // 滚动位置应恢复到离开时的位置
    await expect
      .poll(() => page.evaluate(() => document.querySelector<HTMLElement>(".body")?.scrollTop ?? 0))
      .toBeGreaterThanOrEqual(expected - 4);
    const restored = await page.evaluate(() => document.querySelector<HTMLElement>(".body")?.scrollTop ?? 0);
    expect(Math.abs(restored - expected)).toBeLessThanOrEqual(4);
  });
});
