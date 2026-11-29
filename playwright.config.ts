import { defineConfig, devices } from "@playwright/test";
import path from "node:path";

const PORT = 3111;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const root = process.cwd();
const testDataDir = path.join(root, ".testrun", "data");
const testAssetsDir = path.join(root, "design-demos", "assets");

// 白名单环境：webServer 子进程（含 fresh build）不继承全量 shell 环境（已实测最小环境可稳定启动）
const fixedEnv: Record<string, string> = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: process.env.HOME ?? "/tmp",
  MINGDRAMA_FIXED_DATA: "1",
  MINGDRAMA_DATA_DIR: testDataDir,
  MINGDRAMA_TEST_ASSETS_DIR: testAssetsDir,
  MINGDRAMA_ADMIN_USERNAME: "aming",
  MINGDRAMA_ADMIN_PASSWORD: "ming-drama-admin",
  MINGDRAMA_BETTER_AUTH_SECRET: "test-secret-for-playwright-only-0123456789abcdef",
  // NEXT_PUBLIC_FIXED_DATA 在构建期内联进客户端产物，必须在 build 前设置
  NEXT_PUBLIC_FIXED_DATA: "1",
  NEXT_TELEMETRY_DISABLED: "1",
  // standalone server.js 会读 HOSTNAME 决定监听地址；显式固定，避免继承 shell 的 HOSTNAME
  HOSTNAME: "127.0.0.1",
  PORT: String(PORT),
};

export default defineConfig({
  testDir: "tests",
  timeout: 90_000,
  expect: { timeout: 12_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    colorScheme: "dark",
  },
  globalSetup: path.resolve("tests/global-setup.ts"),
  projects: [
    {
      name: "desktop",
      testMatch: /tests\/e2e\/.*\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
    {
      name: "mobile",
      testMatch: /tests\/e2e\/.*\.spec\.ts/,
      use: {
        ...devices["iPhone 13"],
        // 用 Chromium 做移动触屏仿真（WebKit 未安装；行为一致：视口/触屏/UA）
        browserName: "chromium",
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 1,
      },
    },
    {
      name: "visual",
      testMatch: /tests\/visual\/.*\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], deviceScaleFactor: 1, colorScheme: "dark" },
    },
  ],
  webServer: {
    // fresh 构建、清库都必须发生在服务器启动之前（Playwright 先起 webServer 再跑
    // globalSetup，因此二者都放进本命令，保证干净检出可直接跑通、且测的必是新构建）。
    // 迭代调试可用 PLAYWRIGHT_SKIP_BUILD=1 跳过构建。
    command: `[ -n "$PLAYWRIGHT_SKIP_BUILD" ] || (rm -rf "${root}/.next/standalone" && pnpm build); ` +
      `rm -rf "${testDataDir}" && mkdir -p "${testDataDir}/media" && node ${path.join(root, ".next", "standalone", "server.js")}`,
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 300_000,
    env: fixedEnv,
  },
});
