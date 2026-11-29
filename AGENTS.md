<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## 项目指引

- 运行与部署:README.md;行为规格与设计决定:docs/design.md(动手前先读)
- 常用命令:`pnpm dev`、`pnpm build`、`pnpm lint`、`pnpm typecheck`、`pnpm test`;e2e 与视觉对照分开跑:`pnpm test:e2e`、`pnpm test:visual`
- 结构:`src/app` 页面与 API 路由,`src/lib` 领域层与取源层,`drizzle/` 迁移(改 schema 后 `pnpm db:generate`)
- 改可见样式需同步 `design-demos/01-portal.html` 原型(项目约定)
