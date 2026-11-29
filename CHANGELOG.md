# Changelog

本文件记录 MingDrama（小明短剧）的版本变更，遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [语义化版本 2.0.0](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.2.0] - 2026-11-29

### 新增
- 搜索结果支持多来源相关度重排、按来源筛选与低相关推荐折叠。
- 首页与找剧页默认频道支持按 `AI > 漫剧 > 真人 > 接口首项` 优先级自动选取（保持原有频道展示顺序不变），首页顶部 Hero 焦点推荐跟随默认频道前 5 部且切 Tab 不抖动。

### 修复
- 修复移动端搜索框聚焦放大页面导致搜索按钮超出视口的问题。

### 优化
- 生产 Docker 镜像运行层精简为纯 `debian:12-slim` + 单一 `node` 二进制，移除未使用的 `sharp`/`@img` 依赖与非本架构 `better-sqlite3` 预编译文件，进一步缩小镜像体积并消除多余工具链攻击面。

## [0.1.0] - 2026-11-29

### 新增
- 自托管多用户短剧点播站点（Next.js 16 + SQLite/Drizzle + Better Auth argon2id），强制登录、服务器零视频流量直连 CDN。
- 多来源短剧浏览、榜单、题材筛选、并发逐源搜索、剧集详情选集与浏览器直连下载。
- 桌面宽屏影院与移动端全屏沉浸竖滑播放页，支持断点续播、自动连播、倍速/清晰度跨剧记忆、加密流本地解密（WebCrypto 优先 + 非安全上下文 Worker 降级）与自托管 HEVC WASM 软解兜底。
- 按剧聚合的观看历史、收藏与上新日历、下载历史、个人设置与超级管理员后台（用户管理、邀请码注册、内置/自定义来源配置）。
- 新增 GitHub Actions CI 门禁与 `ghcr.io`（`linux/amd64`）自动化发版流水线、Trivy 镜像漏洞扫描、`compose.prod.yaml` 与 Caddy HTTPS 反代部署示例。

### 变更
- 将可选外部签名服务（GPL-2.0）从公开仓库剥离为独立私有仓库维护，公开主仓库与公共镜像保持纯 MIT，通过 `MINGDRAMA_SDK_SIGNER` / 只读卷挂载按需扩展。
- 重构 `Dockerfile`：修复 runner 层 `chown -R` 导致的镜像体积翻倍问题，代码目录保持只读运行并启用 BuildKit pnpm 缓存。
