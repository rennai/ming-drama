import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.{ts,tsx}"],
    globals: true,
    testTimeout: 30000,
    env: {
      // 单元测试绝不拉起签名服务进程（取源层单测各自打桩；需要测它时用 vi.stubEnv 覆盖）
      MINGDRAMA_SDK_SIGNER: "off",
    },
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
});
