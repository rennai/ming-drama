import { expect, test, type Page } from "@playwright/test";

/**
 * 搜索页状态闭环（0001 计划 §2.3；design.md §5.4）：
 *  - 搜索词同步 URL（?q=）：点进剧集再返回结果不丢
 *  - 一键清空按钮与逐字删空：回到历史/热词态并移除 ?q
 *  - 无搜索历史时收敛展示（不出现「清空」按钮）
 */

const BASE = process.env.MINGDRAMA_BASE_URL ?? "http://127.0.0.1:3111";

async function login(page: Page) {
  await page.goto(`${BASE}/login`);
  await page.fill(".lcard input >> nth=0", "aming");
  await page.fill(".lcard input[type=password]", "ming-drama-admin");
  await page.click(".btnin");
  await page.waitForURL(`${BASE}/`, { timeout: 15000 });
}

test.describe("搜索页状态闭环", () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test("搜索词同步 URL，带 ?q= 直开自动搜索且进详情再返回结果不丢", async ({ page }) => {
    await page.goto(`${BASE}/search`);
    await page.fill(".sbig input", "闪婚");
    await page.click('.sbig button:has-text("搜索")');
    await expect(page).toHaveURL(/\/search\?q=/);
    await expect(page.locator(".grid .card").first()).toBeVisible();

    await page.locator(".grid .card").first().click();
    await expect(page).toHaveURL(/\/series\//);
    await page.goBack();
    await expect(page).toHaveURL(/\/search\?q=/);
    await expect(page.locator(".grid .card").first()).toBeVisible({ timeout: 10000 });
  });

  test("一键清空按钮：清词、移除 ?q、回历史/热词态并重新聚焦输入框", async ({ page }) => {
    await page.goto(`${BASE}/search`);
    await page.fill(".sbig input", "闪婚");
    const clr = page.locator('.sbig button[aria-label="清空搜索词"]');
    await expect(clr).toBeVisible();
    await page.click('.sbig button:has-text("搜索")');
    await expect(page).toHaveURL(/\/search\?q=/);
    await expect(clr).toBeVisible();
    await clr.click();
    await expect(page).toHaveURL(/\/search$/);
    await expect(page.locator(".sbig input")).toHaveValue("");
    await expect(clr).toHaveCount(0);
    // 回到历史/热词区
    await expect(page.locator(".fk", { hasText: "搜索历史" })).toBeVisible();
    await expect(page.locator(".fk", { hasText: "热门搜索" })).toBeVisible();
    await expect(page.locator(".grid .card")).toHaveCount(0);
    // 焦点回到输入框（继续输入即可直接搜索）
    await expect(page.locator(".sbig input")).toBeFocused();
  });

  test("逐字删空输入：退出旧结果态回到历史/热词区", async ({ page }) => {
    await page.goto(`${BASE}/search`);
    await page.fill(".sbig input", "漫剧");
    await page.click('.sbig button:has-text("搜索")');
    await expect(page).toHaveURL(/q=/);
    await page.fill(".sbig input", "");
    await expect(page).toHaveURL(/\/search$/);
    await expect(page.locator(".fk", { hasText: "搜索历史" })).toBeVisible();
    await expect(page.locator(".fk", { hasText: "热门搜索" })).toBeVisible();
    await expect(page.locator(".grid .card")).toHaveCount(0);
  });

  test("无搜索历史时收敛展示：不出现「清空」按钮", async ({ page }) => {
    await page.request.delete(`${BASE}/api/me/search-history`);
    // 用例结束后恢复种子历史（闪婚、漫剧），避免污染同批次其他用例
    try {
      await page.goto(`${BASE}/search`);
      const historyRow = page.locator(".frow").filter({ has: page.locator(".fk", { hasText: "搜索历史" }) });
      await expect(historyRow).toContainText("暂无搜索历史");
      await expect(historyRow.locator("button", { hasText: "清空" })).toHaveCount(0);
    } finally {
      await page.request.post(`${BASE}/api/me/search-history`, { data: { keyword: "闪婚" } });
      await page.request.post(`${BASE}/api/me/search-history`, { data: { keyword: "漫剧" } });
    }
  });

  test("移动端失焦后再聚焦搜索框：字号 ≥16px 防 iOS 缩放且搜索按钮不超出屏幕", async ({ page }) => {
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${BASE}/search`);
      const input = page.locator(".sbig input");
      const btn = page.locator('.sbig > button:has-text("搜索")');
      await expect(input).toBeVisible();
      await expect(btn).toBeVisible();

      // 模拟：点击空白处失焦 -> 再点击搜索框聚焦
      await page.locator(".mhead").click();
      await expect(input).not.toBeFocused();
      await input.click();
      await expect(input).toBeFocused();

      const fontSize = await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      expect(fontSize, `width=${width} 输入框字号须 ≥16px 防 iOS 自动放大`).toBeGreaterThanOrEqual(16);

      const btnBox = (await btn.boundingBox())!;
      const inputBox = (await input.boundingBox())!;
      expect(btnBox.x + btnBox.width, `width=${width} 搜索按钮右边界不超屏`).toBeLessThanOrEqual(width);
      expect(inputBox.x + inputBox.width, `width=${width} 输入框不溢出覆盖按钮`).toBeLessThanOrEqual(btnBox.x);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow, `width=${width} 页面无横向溢出`).toBe(false);
    }
  });

  test("多源搜索：精确命中跨源置顶、低相关默认折叠、来源 chip 筛选生效", async ({ page }) => {
    await page.route("**/api/catalog/meta", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          sources: [
            { id: "hongguo", label: "红果", enabled: true, core: true, channels: [], categories: [], sorts: [] },
            { id: "xifan", label: "西饭", enabled: true, core: false, channels: [], categories: [], sorts: [] },
          ],
        }),
      });
    });
    await page.route("**/api/search?*", async (route) => {
      const url = new URL(route.request().url());
      const src = url.searchParams.get("source");
      if (src === "hongguo") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            query: "长夜将明",
            groups: [
              {
                source: "hongguo",
                sourceLabel: "红果",
                hasMore: false,
                items: [
                  {
                    id: "101",
                    source: "hongguo",
                    title: "无关推荐凑数剧A",
                    cover: "/test-assets/posters/p01_shanhun.jpg",
                    tags: ["甜宠"],
                    status: "fin",
                    updatedEps: 60,
                    totalEps: 60,
                    heat: "100万",
                  },
                  {
                    id: "102",
                    source: "hongguo",
                    title: "长夜将明",
                    cover: "/test-assets/posters/p03_changye.jpg",
                    tags: ["悬疑"],
                    status: "fin",
                    updatedEps: 72,
                    totalEps: 72,
                    heat: "7800万",
                  },
                ],
              },
            ],
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          query: "长夜将明",
          groups: [
            {
              source: "xifan",
              sourceLabel: "西饭",
              hasMore: false,
              items: [
                {
                  id: "xf:201",
                  source: "xifan",
                  title: "长夜将明",
                  cover: "/test-assets/posters/p03_changye.jpg",
                  tags: ["悬疑"],
                  status: "fin",
                  updatedEps: 72,
                  totalEps: 72,
                  heat: "1200万",
                },
                {
                  id: "xf:202",
                  source: "xifan",
                  title: "豪门替嫁新娘",
                  cover: "/test-assets/posters/p02_chongsheng.jpg",
                  tags: ["豪门"],
                  status: "fin",
                  updatedEps: 80,
                  totalEps: 80,
                  heat: "50万",
                },
              ],
            },
          ],
        }),
      });
    });

    await page.goto(`${BASE}/search`);
    await page.fill(".sbig input", "长夜将明");
    await page.click('.sbig > button:has-text("搜索")');

    // 主区只显示 2 条精确命中（红果优先于西饭），卡片带来源角标
    const primaryCards = page.locator(".body > .grid .card");
    await expect(primaryCards).toHaveCount(2);
    await expect(primaryCards.nth(0)).toContainText("长夜将明");
    await expect(primaryCards.nth(0).locator(".srcbdg")).toHaveText("红果");
    await expect(primaryCards.nth(1).locator(".srcbdg")).toHaveText("西饭");

    // 2 条凑数剧默认折叠在「更多相关推荐」中
    await expect(page.locator(".srel .grid")).toHaveCount(0);
    const toggle = page.locator(".srel-btn");
    await expect(toggle).toContainText("更多相关推荐（2 部）");
    await toggle.click();
    await expect(page.locator(".srel .grid .card")).toHaveCount(2);
    await expect(toggle).toContainText("收起相关推荐（2 部）");

    // 来源筛选 chip：切到「西饭」只看西饭 1 条精确 + 1 条折叠推荐
    await page.locator('.frow .chip:has-text("西饭")').click();
    await expect(page.locator(".body > .grid .card")).toHaveCount(1);
    await expect(page.locator(".body > .grid .card").first().locator(".srcbdg")).toHaveText("西饭");
    await expect(page.locator(".srel-btn")).toContainText("更多相关推荐（1 部）");
    await expect(page.locator(".srel .grid")).toHaveCount(0);
  });

  test("详情页系列剧弹层：加载中不闪空态、竖版封面与完整标题、显示集数与热度/标签并可点标题跳到续作", async ({ page }) => {
    let releaseSequel!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSequel = resolve;
    });
    await page.route("**/api/series/2/sequel*", async (route) => {
      await gate;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: [
            {
              id: "3",
              source: "hongguo",
              title: "蜜梨传3",
              cover: "/test-assets/posters/p03_changye.jpg",
              tags: ["甜宠"],
              status: "fin",
              statusUnknown: true,
              updatedEps: 71,
              totalEps: 71,
              heat: "",
            },
            {
              id: "4",
              source: "hongguo",
              title: "重启七零，逐梦长空之风云再起完整标题测试",
              cover: "/test-assets/posters/p03_changye.jpg",
              tags: ["年代"],
              status: "fin",
              updatedEps: 80,
              totalEps: 80,
              heat: "4448万",
            },
          ],
        }),
      });
    });

    await page.goto(`${BASE}/series/2`);
    const nextBtn = page.locator('button:has-text("系列剧"):visible');
    await expect(nextBtn).toBeVisible();
    await nextBtn.click();

    const modal = page.locator(".modal");
    await expect(modal).toBeVisible();
    await expect(modal).toContainText("正在查找系列剧…");
    await expect(modal).not.toContainText("未找到同系列剧集");

    releaseSequel();
    await expect(modal).toContainText("蜜梨传3");
    await expect(modal).toContainText("共 71 集 · 甜宠");
    await expect(modal).toContainText("重启七零，逐梦长空之风云再起完整标题测试");
    await expect(modal).toContainText("全 80 集 · 4448万热度");

    const thumbBox = await modal.locator(".lrow.seqrow .thumb").first().boundingBox();
    expect(thumbBox).not.toBeNull();
    expect(thumbBox!.height).toBeGreaterThan(thumbBox!.width);

    const titleWhiteSpace = await modal
      .locator(".lrow.seqrow .li b")
      .first()
      .evaluate((el) => getComputedStyle(el).whiteSpace);
    expect(titleWhiteSpace).toBe("normal");

    await modal.locator(".li").first().click();
    await expect(page).toHaveURL(/\/series\/3$/);
  });
});
