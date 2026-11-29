import { defineConfig, globalIgnores } from "eslint/config";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextCoreWebVitals,
  ...nextTypescript,
  globalIgnores([
    // eslint-config-next 默认忽略：
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // 本仓库额外忽略：
    "design-demos/**",
    "reference/**",
    "docs/**",
    "scripts/**",
    "playwright-report/**",
    "test-results/**",
    "drizzle/**",
    // 静态资源：软解库原样摆放的那份与 wasm 解码器（第三方构建产物）
    "public/software/**",
  ]),
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "no-restricted-globals": ["error", "event"],
    },
  },
]);

export default eslintConfig;
