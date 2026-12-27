import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/**
 * 云端配对投屏（/tv 接收端 + 手机 /play 遥控）：
 *  - 未登录访问 /tv 重定向到 /login，未登录调用 /api/tv/* 返回 401
 *  - 同账号双端联动：手机端打开投屏抽屉发现 TV 端 → 一键投屏 → 手机自动暂停进入遥控 →
 *    TV 端直连拉流播放 → 手机端遥控暂停/播放/切集 → 结束投屏回到手机端续播
 *  - 跨用户严格隔离：其他账号看不到也控制不了本人电视
 */

const BASE = process.env.MINGDRAMA_BASE_URL ?? "http://127.0.0.1:3111";

async function loginPage(page: Page, username: string, password: string) {
  await page.goto(`${BASE}/login`);
  await page.fill(".lcard input >> nth=0", username);
  await page.fill(".lcard input[type=password]", password);
  await page.click(".btnin");
  await page.waitForURL(`${BASE}/`, { timeout: 15000 });
}

test.describe("电视接收端与手机云端投屏遥控", () => {
  test("未登录访问 /tv 与 /api/tv/devices 均被拦截", async ({ request }) => {
    const pageRes = await request.get(`${BASE}/tv`, { maxRedirects: 0 });
    expect(pageRes.status()).toBe(307);
    expect(pageRes.headers().location ?? "").toContain("/login");

    const apiRes = await request.get(`${BASE}/api/tv/devices`);
    expect(apiRes.status()).toBe(401);
  });

  test("双端闭环：手机投屏到 /tv、遥控播停切集、结束投屏回到手机，且跨用户隔离", async ({
    browser,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "仅跑一次双端协同用例");

    const tvCtx: BrowserContext = await browser.newContext({
      viewport: { width: 1280, height: 720 },
    });
    const phoneCtx: BrowserContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });

    let createdUserId: string | null = null;
    const tvPage = await tvCtx.newPage();
    const phonePage = await phoneCtx.newPage();

    try {
      await loginPage(tvPage, "aming", "ming-drama-admin");
      await tvPage.goto(`${BASE}/tv`);
      await expect(tvPage.getByTestId("tv-standby-card")).toBeVisible({ timeout: 10000 });
      await expect(tvPage.getByTestId("tv-pair-code")).toHaveText(/^\d{4}$/, { timeout: 10000 });
      await tvPage.locator(".tvunlock-btn").click();
      await expect(tvPage.locator(".tvunlock-btn")).toHaveClass(/\bok\b/);

      const tvDeviceId = await tvPage.evaluate(() => window.localStorage.getItem("mingdrama:tvDeviceId") ?? "");
      expect(tvDeviceId).toMatch(/^tv_/);

      // 手机端进入播放页并打开投屏抽屉
      await loginPage(phonePage, "aming", "ming-drama-admin");
      await phonePage.goto(`${BASE}/play/2/62`);
      await phonePage.waitForSelector(".playpage");

      await phonePage.click('.pvtop button[aria-label="投屏"]');
      const list = phonePage.getByTestId("tv-device-list");
      await expect(list).toBeVisible({ timeout: 10000 });
      await expect(list).toContainText("客厅电视");

      // 跨用户隔离验证：新建普通用户无法看见或控制 aming 的电视
      const otherName = `tvuser_${Date.now()}`;
      const createRes = await phoneCtx.request.post(`${BASE}/api/admin/users`, {
        data: { username: otherName, name: "隔离测试", password: "test-password-123" },
      });
      if (createRes.ok()) {
        const created = (await createRes.json()) as { user?: { id: string } };
        createdUserId = created.user?.id ?? null;

        const otherCtx = await browser.newContext();
        const otherLogin = await otherCtx.request.post(`${BASE}/api/auth/login`, {
          data: { username: otherName, password: "test-password-123" },
        });
        expect(otherLogin.ok()).toBe(true);
        const otherList = await (await otherCtx.request.get(`${BASE}/api/tv/devices`)).json();
        expect(otherList.devices).toEqual([]);
        const hijack = await otherCtx.request.post(
          `${BASE}/api/tv/devices/${encodeURIComponent(tvDeviceId)}/command`,
          { data: { type: "play" } },
        );
        expect(hijack.status()).toBe(404);
        await otherCtx.close();
      }

      // 手机端一键投屏
      await list.locator(".pvtv-castbtn").first().click();
      const remotePanel = phonePage.getByTestId("tv-remote-panel");
      await expect(remotePanel).toBeVisible({ timeout: 10000 });
      await expect(remotePanel).toContainText("可锁屏");

      // TV 端收到指令并开始拉流播放第 62 集
      await expect(tvPage.getByTestId("tv-stage")).toBeVisible({ timeout: 10000 });
      await expect(tvPage.getByTestId("tv-playing-title")).toContainText("第 62 集");
      await expect
        .poll(() =>
          tvPage.evaluate(() => {
            const v = document.querySelector(".tvvideo") as HTMLVideoElement | null;
            return v ? { paused: v.paused, muted: v.muted, volume: v.volume } : null;
          }),
          { timeout: 15000 },
        )
        .toEqual({ paused: false, muted: false, volume: 1 });

      // 手机端遥控暂停 → TV 端实时暂停
      await remotePanel.locator('.pvtv-ctrl.pri:has-text("暂停")').click();
      await expect
        .poll(() => tvPage.evaluate(() => (document.querySelector(".tvvideo") as HTMLVideoElement | null)?.paused), {
          timeout: 10000,
        })
        .toBe(true);

      // 手机端遥控恢复播放 → TV 端实时恢复
      await remotePanel.locator('.pvtv-ctrl.pri:has-text("播放")').click();
      await expect
        .poll(() => tvPage.evaluate(() => (document.querySelector(".tvvideo") as HTMLVideoElement | null)?.paused), {
          timeout: 10000,
        })
        .toBe(false);

      // 手机端遥控上一集 → TV 端切到第 61 集并播起
      await remotePanel.locator('.pvtv-ctrl:has-text("上一集")').click();
      await expect(tvPage.getByTestId("tv-playing-title")).toContainText("第 61 集", { timeout: 10000 });
      await expect(remotePanel).toContainText("第 61 集", { timeout: 10000 });

      // 手机端结束投屏并回到手机 → TV 端回待机屏，手机切到第 61 集
      await remotePanel.locator(".pvtv-stop").click();
      await expect(tvPage.getByTestId("tv-standby-card")).toBeVisible({ timeout: 10000 });
      await expect(phonePage).toHaveURL(/\/play\/2\/61$/, { timeout: 10000 });
    } finally {
      if (createdUserId) {
        await phoneCtx.request.delete(`${BASE}/api/admin/users/${createdUserId}`).catch(() => {});
      }
      await tvCtx.close();
      await phoneCtx.close();
    }
  });
});

test("手机关闭后，电视端软解连播遇到 load 挂起时自动重试同一集", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "仅跑一次双端协同用例");
  const tv = await browser.newPage();
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await tv.addInitScript(() => {
      const original = HTMLMediaElement.prototype.canPlayType;
      HTMLMediaElement.prototype.canPlayType = function (type) {
        return /hvc1|hev1/.test(type) ? "" : original.call(this, type);
      };
    });
    await tv.route("**/api/series/2/link*", (route) => {
      const ep = route.request().postDataJSON().ep;
      return route.fulfill({ json: { codec: "hevc", url: `/fixture/${ep}.mp4`, encrypted: false } });
    });
    // 自带黑帧样片转为 HEVC + 静音 AAC，使用真实 AVPlayer、Worker 和 WASM。
    await tv.route("**/fixture/*.mp4", (route) =>
      route.fulfill({ path: "tests/assets/tv-hevc-aac.mp4", contentType: "video/mp4" }),
    );
    await tv.route("**/software/avplayer/lib/entry.js", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: `
          import AVPlayer from "./avplayer.js";
          let count = 0;
          export default class extends AVPlayer {
            async load(...args) {
              const attempt = ++count;
              await super.load(...args);
              document.body.dataset.loadAttempt = String(attempt);
              if (attempt === 2) return new Promise(() => {});
            }
          }`,
      }),
    );
    await loginPage(tv, "aming", "ming-drama-admin");
    await tv.goto(`${BASE}/tv`);
    await expect(tv.getByTestId("tv-pair-code")).toHaveText(/^\d{4}$/);
    await tv.locator(".tvunlock-btn").click();
    await loginPage(phone, "aming", "ming-drama-admin");
    await phone.goto(`${BASE}/play/2/61`);
    await phone.click('.pvtop button[aria-label="投屏"]');
    await phone.getByTestId("tv-device-list").locator(".pvtv-castbtn").first().click();
    await expect(tv.getByTestId("tv-playing-title")).toContainText("第 61 集");
    await expect(tv.locator(".tvvideo")).toHaveCSS("opacity", "1");
    await phone.close();
    await expect(tv.locator("body")).toHaveAttribute("data-load-attempt", "2");
    await expect(tv.getByTestId("tv-playing-title")).toContainText("第 62 集");
    await expect(tv.locator(".tvloading")).toContainText("软解");
    await expect(tv.locator("body")).toHaveAttribute("data-load-attempt", "3", { timeout: 25000 });
    await expect(tv.locator(".tvvideo")).toHaveCSS("opacity", "1");
    await expect(tv.getByTestId("tv-playing-title")).toContainText("第 62 集");
    await expect(tv.locator(".tvloading")).toHaveCount(0);
    await expect.poll(() => tv.locator("video.tvvideo").evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  } finally {
    await phone.close();
    await tv.close();
  }
});
