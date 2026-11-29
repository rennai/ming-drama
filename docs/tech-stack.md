# 技术栈与工程约定 — MingDrama

技术选型（已确认）与开发约定。选型原则：**AI 开发友好**——训练数据密度（生成代码开箱可运行率）优先，其次约定明确性、类型反馈环、生态文档质量。

## 选型总表（14 项）

| # | 项 | 选型 | 备选（未采纳） |
|---|---|---|---|
| 1 | 语言 | **TypeScript** | JavaScript + JSDoc；JavaScript |
| 2 | 框架/路由 | **Next.js App Router + React 19**（Next.js 16+，Turbopack） | Pages Router；混合 |
| 3 | 样式与组件 | **Tailwind CSS + shadcn/ui**（管理后台表格用 TanStack Table） | Ant Design；MUI |
| 4 | 服务端数据获取 | **TanStack Query** | SWR；RTK Query |
| 5 | 客户端状态 | **Zustand** | Jotai；Redux Toolkit |
| 6 | 表单与校验 | **react-hook-form + zod**（zod 同时用于 API 入参，前后端一套 schema） | TanStack Form；AntD Form |
| 7 | API 层 | **REST Route Handlers + zod**（Node runtime，`/api/*`） | Server Actions；tRPC |
| 8 | 认证 | **Better Auth**（自托管；用户管理 + admin 插件 + 会话开箱） | 自研 jose 会话；Auth.js v5 |
| 9 | 数据存储 | **SQLite + Drizzle ORM**（better-sqlite3，单文件，数据目录挂卷） | JSON 文件；PostgreSQL |
| 10 | 密码哈希 | **Better Auth 内置 argon2** | node:crypto scrypt；bcryptjs |
| 11 | 视频播放器 | **原生 `<video>` + 自研控制条与弹幕**（从桌面版迁移，不引播放器库） | Vidstack；Video.js |
| 12 | 测试 | **Vitest + Playwright** | Jest；node:test |
| 13 | Lint / 格式化 | **ESLint + Prettier** | Biome；oxlint |
| 14 | 包管理器 | **pnpm** | npm；bun |

PWA：仅做 manifest（应用名/图标/standalone 全屏），**不引入 Service Worker**——私人站离线无意义，SW 缓存失效与调试成本大于收益；实现即 Next.js 内置 manifest 配置，无需第三方库。

## 命名规范

| 场景 | 规范 | 示例 |
|---|---|---|
| 显示名/标题（页面 title、manifest name、界面品牌） | 大驼峰 **MingDrama** | `MingDrama（小明短剧）` |
| 文件名/仓库名/包名/资源前缀 | 全小写 + 中划线 **ming-drama** | 仓库 `ming-drama`；图标 `ming-drama-icon-512.png` |

## 关键决策理由

### 认证：Better Auth

Auth.js（NextAuth）已并入 Better Auth 团队维护、处于维护模式；Better Auth 是当前自托管认证的事实标准。与需求严丝合缝：自托管、用户名密码、用户 CRUD、固定超管（admin 插件）、会话管理（登出所有设备）、注册开关。密码哈希（argon2）内置。

### 存储：SQLite + Drizzle

单文件、零运维（挂卷即持久化）、better-sqlite3 同步 API 极简、与 Next 同进程；Drizzle schema 即代码，AI 依据 schema 生成查询几乎不出错；事务保证多用户并发写安全。全部实体（用户/会话/观看记录/收藏/偏好/公告/配置）入库一个 `.db` 文件。PostgreSQL 留作增长后升级路径。

### API 层：REST Route Handlers

REST 与桌面版组件迁移路径最贴合（桌面版 preload API 清单一一对应 `/api/*` 路由），训练数据最多。zod 一套 schema 前后端复用。tRPC 端到端类型安全更强，但与 fetch 适配层设计冲突；Server Actions 不适合流式代理与取链接口。API 路由统一 Node runtime（上游取源模块依赖 Node 环境，不用 Edge）。

### 播放器：不引库

播放交互（双击全屏、S/D 倍速、长按 2 倍速、弹幕设置、WASM 软解、画质增强）全部有桌面版自研实现可迁移；引 Vidstack/Video.js 要推翻重学，收益为负。弹幕同样迁移自研实现。

### 语言：TypeScript

类型是 AI 开发最有效的纠错环（接口形状写错立刻暴露）。从桌面版迁移的 JS 模块渐进补类型（allowJs 共存起步）。

## 框架性能评估（为什么维持 Next.js）

- 曾经的痛点（webpack 构建慢、dev 启动慢）已由 Next.js 16 Turbopack（默认打包器）解决：构建快 2–5 倍、Fast Refresh 快 5–10 倍。
- 本项目运行时从来不是瓶颈：负载为几十并发 × KB 级 JSON；真实延迟在上游接口（百毫秒到秒级）与用户到 CDN 的视频流。
- 关键认知：强制登录的私有站上 SSR/RSC 的两大卖点（SEO、公共首屏）价值归零——选 Next 的真实理由是 AI 训练数据密度（生态最大），不是性能。
- 备选与否决：Vite SPA + Hono API（运行时更轻但省的内存无实质意义、组合训练数据少）；TanStack Start（生态年轻、训练密度低）；Astro/SvelteKit（非 React 生态，与迁移前提冲突）。
- 未被锁死：Better Auth / Drizzle / TanStack Query / Zustand / RHF+zod / shadcn 全部框架无关，未来迁移损失集中在路由与 API 层。

## 落地资源防护

- 生产镜像 `output: standalone` + node:20-slim，不带 dev 依赖
- Node 进程设 `--max-old-space-size` 上限（如 512MB），保护 2G 小机
- API 路由统一 Node runtime；不开 ISR/预取等对私有站无用的特性
- SQLite 与 Next 同进程（better-sqlite3 同步调用），不额外起服务
- dev 模式只在开发机跑，不部署到服务器

## 版本基线

- Next.js 16+（App Router、React 19、Turbopack 默认、缓存默认关闭）
- 其余依赖取实施时当前稳定版，不在本文锁定版本号
