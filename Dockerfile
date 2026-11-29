# syntax=docker/dockerfile:1.7
# MingDrama 生产镜像（多阶段、纯 MIT 洁净镜像；Debian 12 Bookworm + LTS Node 24）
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
# 随后在 builder 阶段清理 standalone 里未使用的 sharp 及非本架构的 better-sqlite3 prebuilds（避免落入 runner 层）
RUN MINGDRAMA_BETTER_AUTH_SECRET=build-placeholder-secret-0123456789 \
    MINGDRAMA_FIXED_DATA= \
    pnpm build \
    && rm -rf \
       .next/standalone/node_modules/sharp \
       .next/standalone/node_modules/@img \
       .next/standalone/node_modules/.pnpm/sharp* \
       .next/standalone/node_modules/.pnpm/@img+* \
    && ARCH="$(node -p 'process.arch')" \
    && find .next/standalone/node_modules -path "*/better-sqlite3/prebuilds/*.node" ! -name "linux-${ARCH}.node" -delete

# ---- 运行层（纯 Debian 12 slim，仅拷入 node 可执行文件，彻底剥离 npm/yarn/corepack 与头文件层）----
FROM debian:12-slim AS runner
WORKDIR /app

LABEL org.opencontainers.image.title="MingDrama" \
      org.opencontainers.image.description="自托管的多人短剧点播网站（服务器零视频流量）" \
      org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    MINGDRAMA_DATA_DIR=/app/data

# 升级 Debian 12 安全补丁，仅装 Node/原生扩展所需运行库（ca-certificates + libstdc++6），
# 先建非 root 用户与可写目录，保证运行态应用代码归 root:root 只读，无多余包管理器。
RUN DEBIAN_FRONTEND=noninteractive apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
       ca-certificates \
       libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 1001 mingdrama \
    && useradd -u 1001 -g mingdrama -m mingdrama \
    && mkdir -p /app/data /app/.next/cache \
    && chown -R mingdrama:mingdrama /app/data /app/.next/cache

COPY --from=builder /usr/local/bin/node /usr/local/bin/node
# standalone 产物已由 postbuild 包含 .next/static 与 public，避免重复 COPY
COPY --from=builder /app/.next/standalone ./
# Drizzle 迁移 SQL（首次启动自动建库建表）
COPY --from=builder /app/drizzle ./drizzle

USER mingdrama

VOLUME ["/app/data"]
EXPOSE 3000

CMD ["node", "server.js"]
