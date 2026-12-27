import { expect, test, type Page } from "@playwright/test";

/**
 * 播放页沉浸布局与交互回归（decisions #60 / #61）：
 *  - 宽屏全高影院：无左侧导航、无连播/预热开关、无右侧悬浮上下集、无弹出选择框；
 *    工具条以 icon 为主，上一集/下一集 icon 置于倍速前，倍速与清晰度点击循环切换文字
 *  - 选集分段突破原 60 集截断（剧 2 共 85 集：1-50 / 51-85）
 *  - 1024px 中等宽屏下单击正常播停
 *  - 窄屏全屏无偏移、无下一集按钮、向上滑动切下一集、双击正中央稳定暂停不闪烁
 */

const BASE = process.env.MINGDRAMA_BASE_URL ?? "http://127.0.0.1:3111";

async function login(page: Page) {
  await page.goto(`${BASE}/login`);
  await page.fill(".lcard input >> nth=0", "aming");
  await page.fill(".lcard input[type=password]", "ming-drama-admin");
  await page.click(".btnin");
  await page.waitForURL(`${BASE}/`, { timeout: 15000 });
}

async function mockSeriesPoster(page: Page) {
  await page.route("**/test-assets/posters/p02_*", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="100%" height="100%" fill="#86462d"/></svg>',
    }),
  );
}

test.describe("播放页交互与布局", () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test("宽屏沉浸影院：无开关与悬浮切集、工具条纯 icon + 循环切换倍速/清晰度、可折叠侧栏", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "mobile", "宽屏专属用例");

    await page.goto(`${BASE}/play/2/62`);
    await page.waitForSelector(".playpage");
    await expect(page.locator(".side")).toHaveCount(0);
    await expect(page.locator(".svnav")).toHaveCount(0);
    await expect(page.locator(".spill")).toHaveCount(0);
    await expect(page.locator(".bigp")).toBeVisible();

    const stageBox = (await page.locator(".stage").boundingBox())!;
    expect(stageBox.height).toBeGreaterThan(600);

    // 选集支持 50 集分段，超过 60 集可选且默认定位 51-85 段
    await expect(page.locator(".eranges .erng")).toHaveText(["1-50", "51-85"]);
    await expect(page.locator(".eranges .erng.on")).toHaveText("51-85");
    await expect(page.locator(".egrid .eg.cur")).toHaveText("62");
    await expect(page.locator(".esub")).toContainText("正在看第 62 集");

    // 时间不重复
    await expect(page.locator(".svtime")).toHaveText(/^\d{2}:\d{2} \/ \d{2}:\d{2}$/);

    // 进度条填充非 0 宽（回归护栏：防止 scaleX/width 改造再次让进度条隐身）
    const fillWidth = (await page.locator(".svbar .seek i").boundingBox())!.width;
    expect(fillWidth).toBeGreaterThan(20);

    // 工具条按钮顺序：上一集、下一集 icon 位于倍速前面
    const prevBox = (await page.locator('.svacts button[aria-label="上一集"]').boundingBox())!;
    const nextBox = (await page.locator('.svacts button[aria-label="下一集"]').boundingBox())!;
    const speedBtn = page.locator('.svacts button[aria-label="切换倍速"]');
    const speedBox = (await speedBtn.boundingBox())!;
    expect(prevBox.x).toBeLessThan(nextBox.x);
    expect(nextBox.x).toBeLessThan(speedBox.x);

    // 倍速点击直接循环切换按钮文字，不弹出选择框
    await expect(speedBtn).toHaveText("1.0×");
    await speedBtn.click();
    await expect(speedBtn).toHaveText("1.25×");
    await expect(page.locator(".pmenu")).toHaveCount(0);

    // 清晰度点击直接循环切换按钮文字，不弹出选择框
    const qualBtn = page.locator('.svacts button[aria-label="切换清晰度"]');
    await expect(qualBtn).toHaveText("自动");
    await qualBtn.click();
    await expect(qualBtn).toHaveText("1080P");
    await expect(page.locator(".pmenu")).toHaveCount(0);

    // 折叠 / 展开右侧选集栏
    await page.click('.svtop button[aria-label="收起选集栏"]');
    await expect(page.locator(".epanel")).toHaveClass(/collapsed/);
    await page.click('.svtop button[aria-label="展开选集栏"]');
    await expect(page.locator(".epanel")).not.toHaveClass(/collapsed/);

    // 点击工具条「上一集」icon 切换到第 61 集：同剧切集应保留刚改过的倍速(1.25×)与清晰度(1080P)
    await page.click('.svacts button[aria-label="上一集"]');
    await expect(page).toHaveURL(/\/play\/2\/61$/);
    await expect(page.locator('.svacts button[aria-label="切换倍速"]')).toHaveText("1.25×");
    await expect(page.locator('.svacts button[aria-label="切换清晰度"]')).toHaveText("1080P");

    // 再点工具条「下一集」切回第 62 集：仍保留 1.25× 与 1080P
    await page.click('.svacts button[aria-label="下一集"]');
    await expect(page).toHaveURL(/\/play\/2\/62$/);
    await expect(page.locator('.svacts button[aria-label="切换倍速"]')).toHaveText("1.25×");
    await expect(page.locator('.svacts button[aria-label="切换清晰度"]')).toHaveText("1080P");
  });

  test("1024px 宽屏不误走窄屏逻辑，从详情进入自动起播", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "mobile", "宽屏专属用例");

    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(`${BASE}/series/2`);
    await page.waitForSelector(".detail .btn1");
    await page.click(".detail .btn1");
    await page.waitForURL(/\/play\/2\/\d+/);

    await expect(page.locator(".stage video")).toHaveCount(1, { timeout: 10000 });

    await page.locator('.egrid .eg:text-is("61")').click();
    await expect(page).toHaveURL(/\/play\/2\/61$/);
    await expect(page.locator(".egrid .eg.cur")).toHaveText("61");

    await page.locator(".stage").click({ position: { x: 200, y: 300 } });
    await expect(page.locator(".bigp")).toBeVisible();

    // 恢复剧 2 演示种子观看进度，避免影响后续独立用例对第 62 集断点时长的断言
    await page.evaluate(async () => {
      await fetch("/api/history/progress", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          seriesId: "2",
          source: "hongguo",
          title: "重生七零:军嫂带娃虐渣去",
          cover: "/test-assets/posters/p02_chongsheng.jpg",
          ep: 62,
          totalEps: 85,
          updatedEps: 62,
          positionSec: 74,
          durationSec: 140,
        }),
      });
    });
  });

  test("窄屏红果风全屏形态：顶栏/简介/底栏选集全屏、更多与投屏抽屉、单击播停、上滑切下一集", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "移动端专属用例");

    await page.goto(`${BASE}/play/2/62`);
    await page.waitForSelector(".playpage");
    await expect(page.locator(".bigp")).toBeVisible();
    await expect(page.locator(".spill")).toHaveCount(0);
    await expect(page.locator(".pvtop")).toBeVisible();
    await expect(page.locator(".pvdock")).toBeVisible();

    // 舞台与底栏完整铺满视口无偏移
    const vpSize = page.viewportSize()!;
    const stageBox = (await page.locator(".stage").boundingBox())!;
    const topBox = (await page.locator(".pvtop").boundingBox())!;
    const dockBox = (await page.locator(".pvdock").boundingBox())!;
    expect(Math.abs(stageBox.y)).toBeLessThan(2);
    expect(Math.abs(dockBox.y + dockBox.height - vpSize.height)).toBeLessThan(2);
    expect(topBox.y).toBeGreaterThanOrEqual(0);
    expect(topBox.y).toBeLessThan(20);
    const scrollOffset = await page.evaluate(() => {
      const sb = document.querySelector(".stagebox") as HTMLElement | null;
      const vp = document.querySelector(".vp") as HTMLElement | null;
      return (sb?.scrollTop ?? 0) + (vp?.scrollTop ?? 0);
    });
    expect(scrollOffset).toBe(0);

    // 顶栏：< 第62集 + 投屏 + 倍速 + 更多
    await expect(page.locator(".pvtop-back")).toContainText("第62集");
    await expect(page.locator('.pvtop button[aria-label="投屏"]')).toBeVisible();
    await expect(page.locator('.pvtop button[aria-label="更多"]')).toBeVisible();

    const speedBtn = page.locator('.pvtop button[aria-label="切换倍速"]');
    await expect(speedBtn).toContainText("1.0×");
    await speedBtn.click();
    await expect(speedBtn).toContainText("1.25×");
    await expect(page.locator(".pmenu")).toHaveCount(0);

    // 左下剧名与简介展开/收起
    await expect(page.locator(".pvinfo-title")).toContainText("重生七零");
    await page.click(".pvinfo-toggle");
    await expect(page.locator(".pvinfo-desc")).toHaveClass(/\bexpanded\b/);
    await page.click(".pvinfo-toggle");
    await expect(page.locator(".pvinfo-desc")).not.toHaveClass(/\bexpanded\b/);

    // 底部全屏按钮进入清屏全屏并可退出
    await page.click('.pvdock button[aria-label="全屏"]');
    await expect(page.locator(".playpage")).toHaveClass(/\bclean\b/);
    await expect(page.locator(".pvdock")).toHaveCount(0);
    await expect(page.locator('button[aria-label="退出全屏"]')).toBeVisible();
    await page.click('button[aria-label="退出全屏"]');
    await expect(page.locator(".playpage")).not.toHaveClass(/\bclean\b/);
    await expect(page.locator(".pvdock")).toBeVisible();

    // 「更多」抽屉切换清晰度为 1080P
    await page.click('.pvtop button[aria-label="更多"]');
    await expect(page.locator('.pvsheet.open[aria-label="更多"]')).toBeVisible();
    await page.locator('.pvsheet[aria-label="更多"] .pvsheet-chip:text-is("1080P")').click();
    await expect(page.locator('.pvsheet[aria-label="更多"] .pvsheet-chip:text-is("1080P")')).toHaveClass(/\bon\b/);
    await page.click('button[aria-label="关闭更多"]');
    await expect(page.locator('.pvsheet.open[aria-label="更多"]')).toHaveCount(0);

    // 「投屏」按钮打开投屏抽屉，展示当前集信息、直链与系统屏幕镜像指引
    await page.click('.pvtop button[aria-label="投屏"]');
    const castSheet = page.locator('.pvsheet.open[aria-label="投屏到电视"]');
    await expect(castSheet).toBeVisible();
    await expect(castSheet).toContainText("第 62 集");
    await expect(castSheet).toContainText("复制本集直链");
    await expect(castSheet).toContainText("系统屏幕镜像");
    await page.click('button[aria-label="关闭投屏"]');
    await expect(page.locator('.pvsheet.open[aria-label="投屏到电视"]')).toHaveCount(0);

    // 暂停态（未点过播放）：在初始第 62 集直接下滑切到第 61 集，应自动播放且复用同一个 <video> 节点
    await page.evaluate(() => {
      const v = document.querySelector(".stage video");
      if (v) (window as unknown as { __mingVideo?: Element }).__mingVideo = v;
    });

    // 底部选集胶囊打开选集抽屉，支持 51-85 分段并点第 61 集
    await page.click('.pvdock button[aria-label="选集"]');
    await expect(page.locator(".epanel.open")).toBeVisible();
    await expect(page.locator(".eranges .erng.on")).toHaveText("51-85");
    await page.locator('.egrid .eg:text-is("61")').click();
    await expect(page).toHaveURL(/\/play\/2\/61$/);

    // 播放中在屏幕正中央单击立即暂停，再次单击立即恢复播放（红果逻辑）
    await expect(page.locator(".stage video")).toHaveCount(1, { timeout: 10000 });
    await expect(page.locator(".bigp")).toHaveCount(0, { timeout: 10000 });
    const cx = Math.round(stageBox.width / 2);
    const cy = Math.round(stageBox.height / 2);
    await page.locator(".stage").click({ position: { x: cx, y: cy } });
    await expect(page.locator(".bigp")).toBeVisible();
    await page.waitForTimeout(350);
    await expect(page.locator(".bigp")).toBeVisible();

    // 再次单击恢复播放，再单击暂停
    await page.locator(".stage").click({ position: { x: cx, y: cy } });
    await expect(page.locator(".bigp")).toHaveCount(0, { timeout: 10000 });
    await page.locator(".stage").click({ position: { x: cx, y: cy } });
    await expect(page.locator(".bigp")).toBeVisible();

    // 小幅慢拖未过阈值（约 70px）应回弹留在第 61 集，不误切且保持暂停态；拖动过程中下一集槽可见且 1:1 跟手
    await page.mouse.move(cx, Math.round(stageBox.height * 0.65));
    await page.mouse.down();
    await page.mouse.move(cx, Math.round(stageBox.height * 0.65) - 70, { steps: 10 });
    await expect(page.locator(".stage-slide-next")).toContainText("第 62 集");
    await page.waitForTimeout(120); // 停顿消除甩动初速度，模拟慢拖犹豫
    await page.mouse.up();
    await page.waitForTimeout(320);
    await expect(page).toHaveURL(/\/play\/2\/61$/);
    await expect(page.locator(".stage-slide-next")).toHaveCount(0);
    await expect(page.locator(".bigp")).toBeVisible();

    // 暂停态向上滑动切下一集（第 61 集 → 第 62 集）：自动播放（不弹出大播放按钮，video 处于播放态），并保留 1.25× 与 1080P
    await page.mouse.move(cx, Math.round(stageBox.height * 0.72));
    await page.mouse.down();
    await page.mouse.move(cx, Math.round(stageBox.height * 0.32), { steps: 6 });
    await page.mouse.up();
    await expect(page).toHaveURL(/\/play\/2\/62$/);
    await expect(page.locator(".bigp")).toHaveCount(0, { timeout: 10000 });
    await expect
      .poll(() => page.evaluate(() => (document.querySelector(".stage video") as HTMLVideoElement | null)?.paused), {
        timeout: 10000,
      })
      .toBe(false);
    await expect(page.locator('.pvtop button[aria-label="切换倍速"]')).toContainText("1.25×");
    await page.click('.pvtop button[aria-label="更多"]');
    await expect(page.locator('.pvsheet[aria-label="更多"] .pvsheet-chip:text-is("1080P")')).toHaveClass(/\bon\b/);
    await page.click('button[aria-label="关闭更多"]');

    // 播放态向下滑动切回上一集（第 62 集 → 第 61 集）：同样自动播放
    await page.mouse.move(cx, Math.round(stageBox.height * 0.3));
    await page.mouse.down();
    await page.mouse.move(cx, Math.round(stageBox.height * 0.72), { steps: 6 });
    await page.mouse.up();
    await expect(page).toHaveURL(/\/play\/2\/61$/);
    await expect(page.locator(".bigp")).toHaveCount(0, { timeout: 10000 });
    await expect
      .poll(() => page.evaluate(() => (document.querySelector(".stage video") as HTMLVideoElement | null)?.paused), {
        timeout: 10000,
      })
      .toBe(false);

    // 播放态再次上滑切第 62 集：自动播放，且整个切集链路复用同一个 <video> DOM 实例
    await page.mouse.move(cx, Math.round(stageBox.height * 0.72));
    await page.mouse.down();
    await page.mouse.move(cx, Math.round(stageBox.height * 0.32), { steps: 6 });
    await page.mouse.up();
    await expect(page).toHaveURL(/\/play\/2\/62$/);
    await expect(page.locator(".bigp")).toHaveCount(0, { timeout: 10000 });
    await expect
      .poll(() => page.evaluate(() => (document.querySelector(".stage video") as HTMLVideoElement | null)?.paused), {
        timeout: 10000,
      })
      .toBe(false);
    const reusedVideo = await page.evaluate(
      () => document.querySelector(".stage video") === (window as unknown as { __mingVideo?: Element }).__mingVideo,
    );
    expect(reusedVideo).toBe(true);

    // 暂停态向下滑动切上一集（第 62 集单击暂停 → 下滑切第 61 集）：同样自动播放
    await page.locator(".stage").click({ position: { x: cx, y: cy } });
    await expect(page.locator(".bigp")).toBeVisible();
    await page.mouse.move(cx, Math.round(stageBox.height * 0.3));
    await page.mouse.down();
    await page.mouse.move(cx, Math.round(stageBox.height * 0.72), { steps: 6 });
    await page.mouse.up();
    await expect(page).toHaveURL(/\/play\/2\/61$/);
    await expect(page.locator(".bigp")).toHaveCount(0, { timeout: 10000 });
    await expect
      .poll(() => page.evaluate(() => (document.querySelector(".stage video") as HTMLVideoElement | null)?.paused), {
        timeout: 10000,
      })
      .toBe(false);

    // 切回第 62 集（剧 2 已更新末集），继续上滑应触发边界回弹与提示而不跳转
    await page.mouse.move(cx, Math.round(stageBox.height * 0.72));
    await page.mouse.down();
    await page.mouse.move(cx, Math.round(stageBox.height * 0.32), { steps: 6 });
    await page.mouse.up();
    await expect(page).toHaveURL(/\/play\/2\/62$/);

    await page.mouse.move(cx, Math.round(stageBox.height * 0.72));
    await page.mouse.down();
    await page.mouse.move(cx, Math.round(stageBox.height * 0.32), { steps: 6 });
    await expect(page.locator(".swipe-edge.bottom")).toHaveText("已经是最后一集");
    await page.mouse.up();
    await page.waitForTimeout(320);
    await expect(page).toHaveURL(/\/play\/2\/62$/);
  });

  test("窄屏冷进入暂停态（未点过播放）直接下滑切集也自动播放", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "移动端专属用例");

    await mockSeriesPoster(page);
    await page.goto(`${BASE}/play/2/62`);
    await page.waitForSelector(".playpage");
    await expect(page.locator(".bigp")).toBeVisible();

    await expect(page.locator(".stage-slide-cur .blur img")).toHaveJSProperty("naturalWidth", 300);
    const stageBox = (await page.locator(".stage").boundingBox())!;
    const cx = Math.round(stageBox.width / 2);

    await page.mouse.move(cx, Math.round(stageBox.height * 0.3));
    await page.mouse.down();
    await page.mouse.move(cx, Math.round(stageBox.height * 0.72), { steps: 6 });
    await page.mouse.up();

    await expect(page).toHaveURL(/\/play\/2\/61$/);
    await expect(page.locator(".bigp")).toHaveCount(0, { timeout: 10000 });
    await expect
      .poll(() => page.evaluate(() => (document.querySelector(".stage video") as HTMLVideoElement | null)?.paused), {
        timeout: 10000,
      })
      .toBe(false);
  });

  test("详情页选择 720P 后点单集播放生效，且播放页 theme-color 切为纯黑", async ({ page }, testInfo) => {
    const isMobile = testInfo.project.name === "mobile";
    await page.goto(`${BASE}/series/2`);
    await page.waitForSelector(".epgrid [data-ep='61']");

    // 详情页非播放路由 theme-color 为深色画布色 #0a0a0d
    const detailThemeColor = await page.evaluate(
      () => document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content ?? "",
    );
    expect(detailThemeColor).toBe("#0a0a0d");

    // 详情页点选 720P 分辨率
    const chipScope = isMobile ? ".mact .qchips" : ".detail .lft .qchips";
    const chip720 = page.locator(`${chipScope} .chip`, { hasText: "720P" });
    await chip720.click();
    await expect(chip720).toHaveClass(/\bon\b/);

    // 监听取链请求，确认携带 quality: "720P"
    const linkReqPromise = page.waitForRequest((req) => req.url().includes("/api/series/2/link") && req.method() === "POST");
    await page.locator(".epgrid [data-ep='61']").click();
    await page.waitForURL(/\/play\/2\/61$/);

    const linkReq = await linkReqPromise;
    expect(linkReq.postDataJSON()).toMatchObject({ ep: 61, quality: "720P" });

    // 播放页清晰度显示 720P
    if (isMobile) {
      await page.click('.pvtop button[aria-label="更多"]');
      await expect(page.locator('.pvsheet[aria-label="更多"] .pvsheet-chip:text-is("720P")')).toHaveClass(/\bon\b/);
      await page.click('button[aria-label="关闭更多"]');
    } else {
      await expect(page.locator('.svacts button[aria-label="切换清晰度"]')).toContainText("720P");
    }

    // 播放页 theme-color 与根背景切为纯黑 #000000
    await expect
      .poll(() =>
        page.evaluate(() => ({
          themeColor: document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content ?? "",
          dataPlay: document.documentElement.dataset.play ?? "",
        })),
      )
      .toEqual({ themeColor: "#000000", dataPlay: "1" });
  });

  test("窄屏播放页支持横屏 90° 旋转、跨集保持并可切回竖屏", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "移动端专属用例");

    await page.goto(`${BASE}/play/2/62`);
    await page.waitForSelector(".playpage");

    // 打开「更多」抽屉切换横屏 90°
    await page.click('.pvtop button[aria-label="更多"]');
    await page.locator('.pvsheet[aria-label="更多"] .pvsheet-chip:has-text("横屏")').click();
    await expect(page.locator(".playpage")).toHaveClass(/\blandscape\b/);
    await page.click('button[aria-label="关闭更多"]');

    const rotatedSize = await page.evaluate(() => {
      const stage = document.querySelector<HTMLElement>(".stage")!;
      return { w: stage.clientWidth, h: stage.clientHeight };
    });
    expect(Math.abs(rotatedSize.w - 844)).toBeLessThanOrEqual(2);
    expect(rotatedSize.h).toBeGreaterThan(300);

    // 选集切到第 61 集：同剧切集仍保持横屏态
    await page.click('.pvdock button[aria-label="选集"]');
    await expect(page.locator(".epanel.open")).toBeVisible();
    await page.locator('.egrid .eg:text-is("61")').click();
    await expect(page).toHaveURL(/\/play\/2\/61$/);
    await expect(page.locator(".playpage")).toHaveClass(/\blandscape\b/);

    // 再从「更多」切回竖屏
    await page.click('.pvtop button[aria-label="更多"]');
    await page.locator('.pvsheet[aria-label="更多"] .pvsheet-chip:has-text("竖屏")').click();
    await expect(page.locator(".playpage")).not.toHaveClass(/\blandscape\b/);
    await page.click('button[aria-label="关闭更多"]');
    const portraitSize = await page.evaluate(() => {
      const stage = document.querySelector<HTMLElement>(".stage")!;
      return { w: stage.clientWidth, h: stage.clientHeight };
    });
    expect(Math.abs(portraitSize.w - 390)).toBeLessThanOrEqual(2);
    expect(portraitSize.h).toBeGreaterThan(750);
  });

  test("窄屏播放页左下剧名按钮可直达剧集详情页", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "移动端专属用例");

    // 从首页「继续观看」直接进入播放页（此时返回钮回到首页而非详情页）
    await page.waitForSelector(".wcard");
    await page.locator(".wcard").first().click();
    await page.waitForURL(/\/play\/([^/]+)\/\d+/);
    const sid = new URL(page.url()).pathname.split("/")[2]!;

    const detailBtn = page.locator('.pvinfo button[aria-label="详情"]');
    await expect(detailBtn).toBeVisible();

    await detailBtn.click();
    await page.waitForURL(new RegExp(`/series/${sid}$`));
    await expect(page.locator(".mhero")).toBeVisible();
  });
});

test("详情选集与取链并行，慢取链有反馈，失败可重试且不重复请求", async ({ page }) => {
  await login(page);
  await page.goto(`${BASE}/series/2`);
  const episode = page.locator(".epgrid [data-ep='61']");
  await episode.waitFor();
  const navigation = Promise.withResolvers<void>();
  const first = Promise.withResolvers<void>();
  const retry = Promise.withResolvers<void>();
  const calls: { ep: number; refresh?: boolean }[] = [];
  await page.route("**/play/2/61*", async (route) => {
    await navigation.promise;
    await route.continue();
  });
  await page.route("**/api/series/2/link*", async (route) => {
    const data = route.request().postDataJSON();
    if (data.ep !== 61) return route.continue();
    calls.push(data);
    if (!data.refresh) {
      await first.promise;
      return route.fulfill({ status: 502, json: { message: "暂时无法获取播放地址" } });
    }
    await retry.promise;
    await route.continue();
  });
  try {
    await episode.click();
    const busy = page.locator(".pbusy");
    await expect(busy).toContainText("正在获取播放地址", { timeout: 1500 });
    await expect.poll(() => calls.length, { timeout: 1500 }).toBe(1);
    navigation.resolve();
    await expect(page.locator(".playpage")).toBeVisible();
    await expect(busy).toContainText("正在获取播放地址");
    await expect(busy).toContainText("耗时较长", { timeout: 7000 });
    first.resolve();
    await expect(page.getByTestId("playfail")).toContainText("暂时无法获取播放地址");
    await page.getByRole("button", { name: "重试取链" }).click();
    await expect(busy).toContainText("正在获取播放地址");
    await expect(busy).not.toContainText("耗时较长");
    const response = page.waitForResponse((r) => r.url().includes("/api/series/2/link") && r.request().postDataJSON().ep === 61);
    retry.resolve();
    expect((await response).headers()["server-timing"]).toMatch(/source;dur=.*total;dur=/);
    await expect(busy).toHaveCount(0);
    await expect(page.getByTestId("playfail")).toHaveCount(0);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.refresh).toBe(true);
  } finally {
    navigation.resolve();
    first.resolve();
    retry.resolve();
  }
});

test("从详情点播软解视频，下载和解码器初始化分别提示，首帧到达后显示视频", async ({ page }) => {
  await login(page);
  await page.addInitScript(() => {
    const original = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (type) {
      return /hvc1|hev1/.test(type) ? "" : original.call(this, type);
    };
  });
  const video = Promise.withResolvers<void>();
  const decoder = Promise.withResolvers<void>();
  await page.route("**/api/series/2/link*", (route) =>
    route.fulfill({ json: { codec: "hevc", url: "/fixture/soft.mp4", encrypted: false } }),
  );
  await page.route("**/fixture/soft.mp4", async (route) => {
    await video.promise;
    await route.fulfill({ path: "tests/assets/tv-hevc-aac.mp4", contentType: "video/mp4" });
  });
  await page.route("**/software/avplayer/lib/entry.js", async (route) => {
    await decoder.promise;
    await route.continue();
  });
  try {
    await page.goto(`${BASE}/series/2`);
    await page.locator(".epgrid [data-ep='61']").click();
    const busy = page.locator(".pbusy");
    await expect(busy).toContainText("正在下载视频");
    await expect(busy.locator(".pbusy-bar")).toHaveCount(0);
    video.resolve();
    await expect(busy).toContainText("正在初始化解码器");
    await expect(page.locator(".stage video")).toHaveCSS("opacity", "0");
    decoder.resolve();
    await expect(page.locator(".stage video")).toHaveCSS("opacity", "1");
    await expect(busy).toHaveCount(0);
    await expect(page.getByTestId("playfail")).toHaveCount(0);
  } finally {
    video.resolve();
    decoder.resolve();
  }
});

test("详情进入播放页时，取链和详情刷新尚未完成也能展示封面、剧名和集数", async ({ page }, testInfo) => {
  await login(page);
  await mockSeriesPoster(page);
  await page.goto(`${BASE}/series/2`);
  const ep = page.locator(".epgrid [data-ep='61']");
  await ep.waitFor();
  const resume = Promise.withResolvers<void>();
  await page.route("**/api/series/2", async (route) => {
    await resume.promise;
    await route.continue();
  });
  await page.route("**/api/series/2/link*", async (route) => {
    await resume.promise;
    await route.continue();
  });
  try {
    await ep.click();
    await expect(page.getByTestId("link-loading")).toBeVisible();
    const poster = page.locator(".stage-slide-cur .frame img");
    await expect(poster).toHaveJSProperty("naturalWidth", 300, { timeout: 2000 });
    await expect(poster).toBeVisible();
    if (testInfo.project.name === "mobile") {
      await expect(page.locator(".pvtop-back")).toContainText("第61集");
      await expect(page.locator(".pvinfo-title")).toContainText("重生七零");
      await expect(page.locator(".pvinfo-snippet")).toBeVisible();
      await expect(page.locator(".pvdock-ep")).toContainText("更新至62集");
    } else {
      await expect(page.locator(".svtop .t")).toContainText("重生七零");
      await expect(page.locator(".egrid .eg.cur")).toHaveText("61");
    }
    resume.resolve();
    await expect(page.locator(".stage video")).toHaveCSS("opacity", "1");
    await expect(page.locator(".stage-slide-cur .frame")).toHaveCount(0);
  } finally {
    resume.resolve();
  }
});

test("直接进入播放页先显示占位和真实集数，封面失败后停止流光", async ({ page }, testInfo) => {
  await login(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const detail = Promise.withResolvers<void>();
  const link = Promise.withResolvers<void>();
  await page.route("**/api/series/2", async (route) => {
    await detail.promise;
    await route.continue();
  });
  await page.route("**/api/series/2/link*", async (route) => {
    await link.promise;
    await route.continue();
  });
  await page.route("**/test-assets/posters/*", (route) => route.abort());
  try {
    await page.goto(`${BASE}/play/2/61`);
    await expect(page.getByTestId("link-loading")).toBeVisible();
    const placeholder = page.locator(".stage-slide-cur .frame .skel");
    await expect(placeholder).toBeVisible({ timeout: 2000 });
    expect(await placeholder.evaluate((el) => getComputedStyle(el, "::after").animationName)).toBe("none");
    const mobile = testInfo.project.name === "mobile";
    await expect(page.locator(mobile ? ".pvtop-back" : ".svtop .t")).toContainText(/第\s*61\s*集/);
    await expect(page.locator(mobile ? ".pvinfo .skel" : ".pinfo .skel").first()).toBeVisible();
    await expect(page.locator(".epanel")).not.toContainText("共 0 集");
    detail.resolve();
    await expect(page.locator(mobile ? ".pvinfo-title" : ".pinfo h4")).toContainText("重生七零");
    await expect(placeholder).toBeHidden();
    await expect(page.getByTestId("link-loading")).toBeVisible();
    link.resolve();
    await expect(page.locator(".bigp")).toBeVisible();
  } finally {
    detail.resolve();
    link.resolve();
  }
});
