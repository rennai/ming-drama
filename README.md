# MingDrama（小明短剧）

自托管的多人短剧点播网站：多来源短剧搜索、在线播放、下载，带用户管理与系统配置，部署在自己的服务器上供家人朋友使用。

## 特性一览

- 强制登录的多用户站点；固定超级管理员管理用户与系统配置
- 多来源短剧目录、榜单、题材、搜索、详情（红果官网线为主，西饭/河马/海外源/自定义源可配）
- 在线播放：视频由浏览器直连 CDN（服务器零视频流量），带票据的直链+兜底代理；加密流由浏览器取回后在本机解密（服务器只多传 16 字节密钥）
- 红果扩展接入：预留可选的外部签名服务子进程行协议接口（`MINGDRAMA_SDK_SIGNER`，不内置于本公开仓库与公共镜像；未挂载时仅播放官网公开集）
- 断点续播、自动连播、倍速、快捷键、原生解不了 HEVC 时自动软解
- 按剧聚合的历史播放（批量检查更新/同剧分组）、收藏与上新日历、下载历史
- 浏览器下载（逐集直连），文件名按模板生成
- 移动端短剧网站形态（底部四 Tab + 全屏沉浸播放），可添加到主屏当 App 使用

## 技术栈

Next.js 16（App Router，TypeScript strict，Turbopack）· React 19 · Tailwind v4 · TanStack Table · zod · Better Auth（argon2id）· SQLite + Drizzle · Vitest + Playwright · pnpm。详见 [docs/tech-stack.md](docs/tech-stack.md)。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/deploy.md](docs/deploy.md) | 自托管部署指南（Docker / Portainer / HTTPS 反代 / 升级与备份） |
| [docs/design.md](docs/design.md) | 概要设计：硬约束、架构、页面与路由、功能模块、数据设计 |
| [docs/tech-stack.md](docs/tech-stack.md) | 技术栈选型、工程约定、命名规范 |
| [docs/feature-map.md](docs/feature-map.md) | 功能对照表：硬约束/功能点/非功能/原型控件 ↔ 实现+测试 |
| [docs/source-spec.md](docs/source-spec.md) | 取源层行为规格与外部扩展子进程协议 |
| [docs/ui-deltas.md](docs/ui-deltas.md) | 视觉对照的新增控件与掩码登记 |
| [docs/decisions.md](docs/decisions.md) | 决策记录（轻量 ADR），持续追加 |
| [docs/brand/guidelines.md](docs/brand/guidelines.md) | 品牌标识（MD Monogram）、矢量/位图素材包与使用规范 |

## 命令

```bash
pnpm install        # 安装依赖
pnpm dev            # 本地开发（仅本机，勿部署在服务器）
pnpm build          # 生产构建（standalone 输出；先摆放软解库，postbuild 复制静态资源）
pnpm start          # 生产运行（next start，本地验证用）
pnpm lint           # ESLint（0 error）
pnpm typecheck      # tsc --noEmit
pnpm test           # Vitest 单元测试
pnpm test:e2e       # Playwright（桌面 1280 + 移动 390 触屏各一遍；fresh 构建+清库）
pnpm test:visual    # 视觉对照（12 路由×3 宽度默认态 + 14 交互态 + 760/761 断点）
pnpm live-smoke           # 真实上游冒烟（本地输出至 .smoke-live/report.md，不入库）
pnpm verify:soft-decoder  # 校验自托管软解 WASM 大小与 SHA-256 清单
pnpm db:generate          # 修改 schema 后生成迁移
node scripts/generate-icons.mjs  # 重新生成应用图标
```

测试基座说明：`test:e2e` / `test:visual` 的 webServer 命令先做一次 fresh 生产构建再启动 `.next/standalone/server.js`（构建与清库都发生在服务器启动之前；固定数据模式 `MINGDRAMA_FIXED_DATA=1`，不访问网络），测试结束后关闭。真实上游只经 `pnpm live-smoke` 显式访问。

## 环境变量

参考 [.env.example](.env.example)：

| 变量 | 说明 |
|---|---|
| `MINGDRAMA_DATA_DIR` | SQLite 数据目录（挂卷持久化；默认 ./data） |
| `MINGDRAMA_BETTER_AUTH_SECRET` | 会话签名密钥（≥16 随机字符，生产建议 32+，必填） |
| `MINGDRAMA_ADMIN_USERNAME` / `MINGDRAMA_ADMIN_PASSWORD` | 首次启动初始化的固定超级管理员 |
| `MINGDRAMA_BASE_URL` | 站点对外地址（默认 http://localhost:3000） |
| `MINGDRAMA_DRIZZLE_DIR` | 迁移目录（可选，默认 ./drizzle；不在工作目录下时指定） |
| `MINGDRAMA_SQLITE_WAL` | 设为 `1` 开启 SQLite WAL 模式（可选；备份注意事项见 [docs/deploy.md](docs/deploy.md)） |
| `MINGDRAMA_SDK_SIGNER` | 可选外部扩展服务入口（不设时默认探测 `sdk-signer/dist/service.mjs`，`off` 停用；公开镜像不包含外部服务） |
| `MINGDRAMA_UPSTREAM_PROXY` | 可选上游取源代理（仅作用于红果官网与外部签名服务出站，视频 CDN 仍由浏览器直连；支持 http/https/socks5/socks5h） |
| `MINGDRAMA_FIXED_DATA` | 测试专用：固定数据模式（生产不要开启） |
| `MINGDRAMA_TEST_ASSETS_DIR` | 测试专用：原型素材目录 |

## 部署（Docker / ghcr.io）

> 完整自托管指南（含 Portainer Stack、Caddy / Nginx / NPM 反向代理、Cloudflare、安全加固、升级回滚与 SQLite 备份）请阅读 **[docs/deploy.md](docs/deploy.md)**。

### 方式 A：使用 GitHub Container Registry 预构建镜像（推荐）

镜像由 GitHub Actions 自动构建发布至 `ghcr.io/rennai/ming-drama`（`linux/amd64` 与 `linux/arm64` 多架构 manifest list，纯 MIT 洁净镜像，Docker 按主机架构自动匹配）：

```bash
export MINGDRAMA_BETTER_AUTH_SECRET=$(openssl rand -base64 32)
export MINGDRAMA_ADMIN_PASSWORD=change-me-before-deploy
export MINGDRAMA_BASE_URL=https://drama.example.com
docker compose -f compose.prod.yaml pull
docker compose -f compose.prod.yaml up -d
```

- 生产环境强烈建议配合 HTTPS 反向代理（见 [docs/deploy.md](docs/deploy.md#4-https-反向代理与域名接入) 与 [deploy/Caddyfile.example](deploy/Caddyfile.example)），保护会话 Cookie 并启用浏览器 WebCrypto 硬件加速解密。
- 首次启动自动建库建表并初始化超级管理员（密码至少 8 位），未登录访问一律被导向登录页。
- 生产镜像多阶段构建（`node:24-bookworm-slim` 构建 + `debian:12-slim` 运行），非 root（UID `1001`）运行、应用目录只读、`--max-old-space-size=512` 保护 2G 小机。
- SQLite 数据目录挂载卷持久化于 `/app/data`。

### 方式 B：本地源码构建

```bash
export MINGDRAMA_BETTER_AUTH_SECRET=$(openssl rand -base64 32)
export MINGDRAMA_ADMIN_PASSWORD=change-me-before-deploy
docker compose up -d --build
```

- 无 Docker 的环境：`pnpm build && node .next/standalone/server.js`（需设置上表必填环境变量；`drizzle/` 目录须在进程工作目录或其上级）。

### 可选外部签名服务接入

本公开仓库与公共容器镜像**不包含**任何第三方逆向签名实现，默认开箱即可播放红果官网公开集与其他来源。

如需挂载自维护的外部签名服务（遵守 [docs/source-spec.md](docs/source-spec.md) 第 12 章 JSONL 子进程协议）：

- Docker 部署：将外部服务目录以只读方式挂载到容器 `/app/sdk-signer`（见 [compose.prod.yaml](compose.prod.yaml) 注释位），或显式指定 `MINGDRAMA_SDK_SIGNER` 入口路径。
- 显式停用：设 `MINGDRAMA_SDK_SIGNER=off`。
- 加密流均由浏览器直连 CDN 并在本机解密（服务器零视频流量不变）；原生解不了 HEVC 的浏览器自动走自托管软解（`public/software/avplayer`），走内容指纹永久缓存。

## 发版与变更记录

- 分支策略：单主干 `main`（Trunk-Based），日常提交跑 `.github/workflows/ci.yml`，不触发发版。
- 版本与发布：遵循 SemVer 2.0.0；更新 `package.json` 版本号与 [CHANGELOG.md](CHANGELOG.md) 后，推送 `vX.Y.Z` 标签即可由 `.github/workflows/release.yml` 自动完成门禁检查、Trivy 镜像扫描、推送 `ghcr.io` 及创建 GitHub Release。

## 目录结构

```
src/app/          路由（页面 + /api REST Route Handlers）
src/components/   站点组件（Shell/卡片/播放器增强/Provider）
src/lib/          db（Drizzle+Better Auth）、auth-lock、media-guard/ticket、
                  source/（取源层：hongguo 真实实现 + fixtures 固定数据）、quality、
                  media/（加密流的本机解密、软解封装、播放控制面）
src/proxy.ts      强制登录中间件（Next 16 proxy）
drizzle/          迁移 SQL（首启自动执行）
tests/unit|e2e|visual  三层自动化测试
public/           图标（ming-drama-icon-<尺寸>.png、maskable、apple-touch-icon）；
                  software/avplayer（软解的 wasm 解码器，自托管；lib/ 由构建脚本现拷、不入库）
scripts/          构建/检查脚本（摆放软解库、解码器校验清单、发版辅助、重复代码检测、真实冒烟）
deploy/           生产部署参考配置（Caddy HTTPS 反代示例）
.github/          GitHub Actions 工作流（CI 校验、ghcr.io 容器发版与安全扫描）
docs/             设计/选型/规格/对照/报告/决策
```

## 许可

MIT。第三方依赖许可均与 MIT 兼容；生产依赖无 GPL/AGPL/SSPL 强著佐权许可证（`pnpm licenses list --prod` 可复核）。`@libmedia/avplayer` 为 LGPL-3.0 库依赖（弱著佐权、未修改源码，见 docs/decisions.md #30）：它的 JS 原样摆放为静态资源、运行时按需加载，wasm 解码器（同项目、未修改）自托管在 `public/software/avplayer`，随附许可全文与来源说明（`NOTICE.txt`）。可选的外部签名服务已完全剥离出本公开仓库（见 decisions #73），主应用仅保留 MIT 许可的通用子进程行协议客户端。
