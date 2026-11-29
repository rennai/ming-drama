# syntax=docker/dockerfile:1.7
# MingDrama 生产镜像（多阶段、纯 MIT 洁净镜像；显式锁定 Debian 12 Bookworm + LTS Node 24，见 docs/decisions.md #23、#73）
FROM node:24-bookworm-slim AS builder
WORKDIR /app

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    NEXT_TELEMETRY_DISABLED=1

# pnpm 通过 corepack 提供（版本与 package.json packageManager 保持一致）
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

COPY . .
# fresh 构建：stage-soft-player + standalone 输出 + postbuild 复制 .next/static 与 public
RUN MINGDRAMA_BETTER_AUTH_SECRET=build-placeholder-secret-0123456789 \
    MINGDRAMA_FIXED_DATA= \
    pnpm build

# ---- 运行层 ----
FROM node:24-bookworm-slim AS runner
WORKDIR /app

LABEL org.opencontainers.image.title="MingDrama" \
      org.opencontainers.image.description="自托管的多人短剧点播网站（服务器零视频流量）" \
      org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    MINGDRAMA_DATA_DIR=/app/data

# 升级 Debian 安全补丁、移除生产运行时无需的 npm/corepack/yarn（减体积并消除自带工具链 CVE），
# 先建非 root 用户与可写目录，避免对整个 /app 执行 chown -R 导致镜像层体积翻倍，
# 同时保证运行态应用代码归 root:root 只读，遵循最小权限原则。
RUN DEBIAN_FRONTEND=noninteractive apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
       /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    && groupadd -g 1001 mingdrama \
    && useradd -u 1001 -g mingdrama -m mingdrama \
    && mkdir -p /app/data /app/.next/cache \
    && chown -R mingdrama:mingdrama /app/data /app/.next/cache

# standalone 产物已由 postbuild 包含 .next/static 与 public，避免重复 COPY
COPY --from=builder /app/.next/standalone ./
# Drizzle 迁移 SQL（首次启动自动建库建表）
COPY --from=builder /app/drizzle ./drizzle

USER mingdrama

VOLUME ["/app/data"]
EXPOSE 3000

CMD ["node", "server.js"]
