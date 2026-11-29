import { expect, test, type Page } from "@playwright/test";

/**
 * 历史播放：自动检测更新后红点刷新、检查更新防重入（0001 计划 §2.1；design.md §5.7）
 */

const BASE = process.env.MINGDRAMA_BASE_URL ?? "http://127.0.0.1:3111";

/** 顶部筛选行里的「检查更新」按钮（明确文案，不用位置选择器） */
const checkBtn = (page: Page) => page.locator('.frow .chip:has-text("检查更新")');

async function login(page: Page) {
  await page.goto(`${BASE}/login`);
  await page.fill(".lcard input >> nth=0", "aming");
  await page.fill(".lcard input[type=password]", "ming-drama-admin");
  await page.click(".btnin");
  await page.waitForURL(`${BASE}/`, { timeout: 15000 });
}

/** 剧 5（逆天神瞳）的种子观看记录：重建为与 fixed-seed 等值（ep=88 / updatedEps=88 / 断点 101/130） */
async function seedSeries5(page: Page, updatedEps: number, ep: number) {
  await page.request.delete(`${BASE}/api/history?seriesId=5&source=hongguo`);
  const resp = await page.request.post(`${BASE}/api/history/progress`, {
    data: {
      seriesId: "5",
      source: "hongguo",
      title: "逆天神瞳",
      cover: "/test-assets/posters/p05_nitian.jpg",
      ep,
      totalEps: 120,
      updatedEps,
      positionSec: 101,
      durationSec: 130,
    },
  });
  expect(resp.ok()).toBe(true);
}

test.describe("历史播放：检测更新", () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test("「检查更新」检测期间禁用防并发重入，完成后提示并恢复", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "mobile", "桌面交互路径，移动端同一逻辑");
    // 等挂载后的首次自动检测请求发出并返回（证明水合完成、React 事件已绑定）
    const firstCheck = page
      .waitForResponse((r) => r.url().includes("/api/history/check-update"), { timeout: 15000 })
      .catch(() => null);
    await page.goto(`${BASE}/history`);
    await firstCheck;
    const btn = checkBtn(page);
    await expect(btn).toBeEnabled();
    // 人为拖慢检测响应，制造可断言的检测窗口
    await page.route("**/api/history/check-update", async (route) => {
      await new Promise((r) => setTimeout(r, 500));
      await route.continue();
    });
    // 注意：不能 await click，也不能用 expect 轮询——被 route 拖慢的检测请求会让 click 协议调用
    // 一直挂着，排在它后面的 expect 轮询要等检测结束才能开始，永远看不到禁用窗口。
    // 用 waitForFunction 在页面主线程轮询（与 route 拦截无关）
    btn.click().catch(() => {});
    await page.waitForFunction(
      () => {
        const btn = Array.from(document.querySelectorAll<HTMLButtonElement>(".body .frow .chip")).find(
          (b) => b.textContent === "检测中…" || b.textContent === "检查更新",
        );
        return Boolean(btn?.disabled) && btn?.textContent === "检测中…";
      },
      undefined,
      { timeout: 15000 },
    );
    // 检测结束：恢复可用与文案，并给出完成 toast
    await page.waitForFunction(
      () => {
        const btn = Array.from(document.querySelectorAll<HTMLButtonElement>(".body .frow .chip")).find(
          (b) => b.textContent === "检测中…" || b.textContent === "检查更新",
        );
        return !btn?.disabled && btn?.textContent === "检查更新";
      },
      undefined,
      { timeout: 15000 },
    );
    await expect(page.locator(".toast")).toContainText("检查完成");
  });

  test("自动检测更新检出新集后列表红点刷新", async ({ page }) => {
    // 重建剧 5 记录：库内 updatedEps=80 落后于上游固定值 88；
    // 打开历史页的自动检测应检出 +8 集并同步刷新列表红点（修复点：此前 total>0 不刷新界面）
    await seedSeries5(page, 80, 80);
    // 用例结束后恢复剧 5 的种子等值记录，避免污染同批次其他用例
    try {
      await page.goto(`${BASE}/history`);
      const row = page.locator(".lrow", { hasText: "逆天神瞳" });
      await expect(row).toBeVisible();
      await expect(row.locator(".bdg.up")).toHaveText("+8 新集", { timeout: 15000 });
      await expect(row.locator(".m2")).toContainText("新增 8 集");
    } finally {
      await seedSeries5(page, 88, 88);
    }
  });
});
