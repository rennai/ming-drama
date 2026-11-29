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
});
