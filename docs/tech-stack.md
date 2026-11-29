# 技术栈与工程约定 — MingDrama

当前生产技术选型与开发约定。选型原则：**精简可靠、低运维成本、强类型反馈环**。

## 选型总表

| # | 项 | 选型 | 说明 |
|---|---|---|---|
| 1 | 语言 | **TypeScript（strict）** | 前后端统一类型约束 |
| 2 | 框架/路由 | **Next.js 16（App Router + Turbopack）+ React 19** | 单体全栈，standalone 生产输出 |
| 3 | 样式与组件 | **Tailwind CSS v4 + 三层主题 Token CSS**（管理后台表格用 `@tanstack/react-table`） | 亮/暗双模式令牌，零重型 UI 框架 |
| 4 | 数据请求与校验 | **原生 `fetch` + `zod`** | 前后端复用校验 schema，轻量无冗余状态库 |
| 5 | API 层 | **REST Route Handlers（Node runtime，`/api/*`）** | 适合流式兜底代理与服务端取源 |
| 6 | 认证与密码哈希 | **Better Auth（admin 插件）+ `argon2`（argon2id）** | 自托管多用户、固定超管、会话管理开箱即用 |
| 7 | 数据存储 | **SQLite + Drizzle ORM（`better-sqlite3`）** | 单文件持久化，数据目录挂卷即备份 |
| 8 | 视频播放与软解 | **原生 `<video>` + 浏览器端 CENC 解密 + `@libmedia/avplayer`（HEVC WASM 软解兜底）** | 零服务器视频流量、零服务端转码 |
| 9 | 测试 | **Vitest + Playwright（E2E + 视觉对照）** | 单元、端到端与多断点视觉三层覆盖 |
| 10 | Lint / 格式化 | **ESLint + Prettier** | 0 error 门禁 |
| 11 | 包管理器 | **pnpm** | 通过 corepack 锁定版本 |

PWA：仅做 Web App Manifest（应用名/图标/standalone 全屏），**不引入 Service Worker**——自托管点播站离线无意义，避免 SW 缓存失效与调试复杂度。

## 命名规范

| 场景 | 规范 | 示例 |
|---|---|---|
| 显示名/标题（页面 title、manifest name、界面品牌） | 大驼峰 **MingDrama** | `MingDrama（小明短剧）` |
| 文件名/仓库名/包名/资源前缀 | 全小写 + 中划线 **ming-drama** | 仓库 `ming-drama`；图标 `ming-drama-icon-512.png` |

## 关键决策理由

### 认证：Better Auth

Better Auth 是当前自托管 TypeScript 应用成熟的认证方案，覆盖用户名密码登录、用户 CRUD、固定超管（admin 插件）、全设备登出与开放注册开关，配合 argon2id 安全哈希。

### 存储：SQLite + Drizzle

单文件、零额外数据库运维（挂卷即持久化）、`better-sqlite3` 同步 API 简洁高效，与 Next.js 同进程运行；Drizzle schema 即迁移依据，事务保证多用户并发写安全。全部业务实体（用户/会话/观看记录/收藏/偏好/搜索与下载历史/系统配置）入库单一 `.db` 文件，支持按需启用 WAL 模式（`MINGDRAMA_SQLITE_WAL=1`）。

### API 层：REST Route Handlers

所有 `/api/*` 路由统一运行于 Node runtime，便于服务端发起上游元数据请求、做 SSRF 公网校验及可选的媒体兜底流式代理，不依赖 Edge runtime。

### 播放器：原生 `<video>` + 自研控制面 + 按需软解

桌面与移动端共享同一套播放控制状态机（双击全屏、快捷键、长按 2×、移动端手势切集、CENC 浏览器端本地解密），仅当浏览器原生不支持 HEVC 时按需加载自托管的 `@libmedia/avplayer`（LGPL-3.0 弱著佐权，未修改源码，随附 `NOTICE.txt` 与 `COPYING.LGPLv3`），按内容指纹永久缓存。

## 落地资源防护

- 生产镜像多阶段构建（`node:24-bookworm-slim` 构建 + `debian:12-slim` 仅拷入 `node` 与 `standalone` 产物），非 root（UID `1001`）运行，应用代码目录只读
- Node 进程建议设 `--max-old-space-size=512`，保护 2G 内存小机
- API 路由统一 Node runtime；关闭对强制登录私有站无意义的 ISR 与 `<Link>` 自动预取
- SQLite 与主进程同容器运行，无需额外数据库容器
- `pnpm dev` 仅用于本地开发，生产统一使用 Docker 镜像或 `pnpm build` 后的 standalone 产物

## 版本基线

- Node.js 24 LTS / pnpm 12（以 `package.json` `packageManager` 为准）
- Next.js 16+（App Router、React 19、Turbopack 默认）
