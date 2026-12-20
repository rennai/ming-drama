# MingDrama 自托管部署指南

本文面向希望在自有服务器（VPS、软路由、NAS 或局域网主机）上自托管部署 **MingDrama** 的用户，涵盖 Docker Compose、Portainer、源码构建、HTTPS 反向代理、升级回滚与 SQLite 备份。

---

## 1. 架构与资源要求

```text
用户浏览器 (HTTPS)
   │  ├── 页面与元数据 API（KB 级流量）──▶ 反向代理 (Caddy / Nginx / NPM) ──▶ MingDrama (:3000)
   │  │                                                                        └── SQLite (/app/data)
   │  └── 视频流播放 / 下载（零服务器流量）──▶ 上游视频 CDN（浏览器直连，no-referrer）
```

- **服务器零视频流量**：视频流由浏览器直接从上游 CDN 拉取（加密流亦在浏览器端本地解密），服务器仅处理登录鉴权、元数据抓取与 SQLite 读写。
- **配置要求**：`1 核 1G` 即可运行，推荐 **`2 核 2G`**；带宽 `3Mbps` 即可支撑数十人日常浏览。
- **架构与系统**：预构建镜像 `ghcr.io/rennai/ming-drama` 为 **`linux/amd64` 与 `linux/arm64` 双架构**（多架构 manifest list，`docker pull` 按主机架构自动匹配，x86 与 ARM64 服务器均可直接使用[方式一](#方式一docker-compose--ghcr-预构建镜像推荐)）。
- **网络要求**：服务器需具备访问上游短剧网站（HTTPS）的出站能力；若服务器出口无法直连上游或触发风控（如 `__ac_nonce` 挑战），可通过可选环境变量 `MINGDRAMA_UPSTREAM_PROXY` 指定 HTTP/HTTPS/SOCKS5 出站代理（仅作用于取源，视频 CDN 仍由浏览器直连）。

---

## 2. 准备环境变量

所有部署方式均需配置以下核心环境变量（完整参考 [.env.example](../.env.example)）：

| 变量名 | 必填 | 默认值 | 说明 |
|---|---|---|---|
| `MINGDRAMA_BETTER_AUTH_SECRET` | **是** | — | 会话签名密钥，至少 16 字符，建议 32 字节随机串：`openssl rand -base64 32` |
| `MINGDRAMA_ADMIN_USERNAME` | 否 | `admin` | 超级管理员用户名（首次启动自动建号，**后续请始终保留**） |
| `MINGDRAMA_ADMIN_PASSWORD` | **首启必填** | — | 超级管理员初始密码（**至少 8 位**；首次启动建号成功后可置空或移除） |
| `MINGDRAMA_BASE_URL` | **是** | `http://localhost:3000` | 站点对外完整地址，生产填 `https://drama.example.com`（不带末尾斜杠） |
| `MINGDRAMA_SQLITE_WAL` | 否 | 空 | 设为 `1` 开启 SQLite WAL 模式，多人并发写入更顺滑（备份注意事项见第 6 节） |
| `MINGDRAMA_SDK_SIGNER` | 否 | 空 | 可选外部扩展服务入口路径（见第 7 节）；公开镜像默认不含外部服务，留空或设为 `off` 即可 |
| `MINGDRAMA_SDK_IDLE_MS` | 否 | `300000` | 外部签名服务闲置退出毫秒数（范围 `60000`–`3600000`，即 1–60 分钟；2G+ 机器可调大至 20–30 分钟减少冷启动） |
| `MINGDRAMA_UPSTREAM_PROXY` | 否 | 空 | 可选上游取源代理，仅作用于红果官网与外部签名服务出站（视频 CDN 仍由浏览器直连）；支持 `http://`、`https://`、`socks5://`、`socks5h://`（可带用户名密码） |
| `NODE_OPTIONS` | 否 | `--max-old-space-size=512` | 限制 Node 堆内存上限，保护 2G 内存小机 |
| `TZ` | 否 | `UTC` | 建议设为 `Asia/Shanghai` |

---

## 3. 部署方式（三选一）

### 方式一：Docker Compose + GHCR 预构建镜像（推荐）

镜像由 GitHub Actions 自动构建并公开推送至 `ghcr.io/rennai/ming-drama`（免登录直接拉取）。

1. **创建部署目录并下载配置文件**：
   ```bash
   mkdir -p /opt/mingdrama && cd /opt/mingdrama
   curl -fsSLO https://raw.githubusercontent.com/rennai/ming-drama/main/compose.prod.yaml
   ```

2. **创建 `.env` 文件**：
   ```bash
   cat > .env <<EOF
   MINGDRAMA_TAG=latest
   MINGDRAMA_BETTER_AUTH_SECRET=$(openssl rand -base64 32)
   MINGDRAMA_ADMIN_USERNAME=admin
   MINGDRAMA_ADMIN_PASSWORD=请替换为至少8位的强密码
   MINGDRAMA_BASE_URL=https://drama.example.com
   MINGDRAMA_SQLITE_WAL=1
   # 可选：上游取源代理（出口受限或触发风控时配置）
   # MINGDRAMA_UPSTREAM_PROXY=socks5h://127.0.0.1:1080
   EOF
   chmod 600 .env
   ```

3. **拉取镜像并启动**：
   ```bash
   docker compose -f compose.prod.yaml pull
   docker compose -f compose.prod.yaml up -d
   ```

> 默认 `compose.prod.yaml` 仅将容器 `3000` 端口绑定在 `127.0.0.1:3000`（供同机反向代理接入，不直接裸露到公网）。若仅在局域网直连，可将端口映射改为 `"3000:3000"`。

---

### 方式二：Portainer Stack 可视化部署

适合已安装 Portainer 的服务器，无需手动 SSH 编辑文件：

1. 进入 Portainer → **Stacks → Add stack**，名称填 `mingdrama`。
2. 在 **Web editor** 中粘贴以下配置：
   ```yaml
   services:
     mingdrama:
       image: ghcr.io/rennai/ming-drama:${MINGDRAMA_TAG:-latest}
       container_name: mingdrama
       restart: unless-stopped
       ports:
         - "127.0.0.1:3000:3000"
       environment:
         MINGDRAMA_BETTER_AUTH_SECRET: ${MINGDRAMA_BETTER_AUTH_SECRET}
         MINGDRAMA_ADMIN_USERNAME: ${MINGDRAMA_ADMIN_USERNAME:-admin}
         MINGDRAMA_ADMIN_PASSWORD: ${MINGDRAMA_ADMIN_PASSWORD:-}
         MINGDRAMA_BASE_URL: ${MINGDRAMA_BASE_URL}
         MINGDRAMA_SQLITE_WAL: ${MINGDRAMA_SQLITE_WAL:-1}
         MINGDRAMA_UPSTREAM_PROXY: ${MINGDRAMA_UPSTREAM_PROXY:-}
         NODE_OPTIONS: --max-old-space-size=512
         TZ: Asia/Shanghai
       volumes:
         - mingdrama-data:/app/data
       healthcheck:
         test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
         interval: 30s
         timeout: 5s
         retries: 3
         start_period: 15s

   volumes:
     mingdrama-data:
   ```
3. 在下方 **Environment variables → Advanced mode** 填入 `MINGDRAMA_BETTER_AUTH_SECRET`、`MINGDRAMA_ADMIN_USERNAME`、`MINGDRAMA_ADMIN_PASSWORD`、`MINGDRAMA_BASE_URL` 等变量（出口受限或触发上游风控时可另加 `MINGDRAMA_UPSTREAM_PROXY`）。
4. 点击 **Deploy the stack**。

---

### 方式三：从源码构建或无 Docker 运行

适合需要二次开发、自定义构建或未安装 Docker 的环境。

- **Docker 本地构建**：
  ```bash
  git clone https://github.com/rennai/ming-drama.git
  cd ming-drama
  # 按第 2 节准备 .env 后执行：
  docker compose up -d --build
  ```
- **Node 24 直接运行（无 Docker）**：
  ```bash
  # 需安装 Node.js 24 LTS 与 pnpm（corepack enable）
  pnpm install --frozen-lockfile
  pnpm build

  MINGDRAMA_DATA_DIR=./data \
  MINGDRAMA_BETTER_AUTH_SECRET="$(openssl rand -base64 32)" \
  MINGDRAMA_ADMIN_USERNAME=admin \
  MINGDRAMA_ADMIN_PASSWORD="your-strong-password" \
  MINGDRAMA_BASE_URL="https://drama.example.com" \
  NODE_OPTIONS="--max-old-space-size=512" \
  node .next/standalone/server.js
  ```
  > 注意：直接运行 `server.js` 时，`drizzle/` 目录须位于当前工作目录或其上级目录，否则需通过 `MINGDRAMA_DRIZZLE_DIR` 显式指定迁移目录路径。

---

## 4. HTTPS 反向代理与域名接入

生产环境**强烈建议前置 HTTPS 反向代理**，原因有二：
1. 保护登录密码与会话 Cookie 不在公网明文传输；
2. 浏览器仅在 HTTPS（或 `localhost`）安全上下文中开放硬件加速 WebCrypto（`crypto.subtle`）；普通 HTTP 下加密流会降级为纯 JS Worker 解密。

> ⚠️ **关键红线：切勿覆盖 `Referrer-Policy` 响应头**  
> 应用默认下发 `Referrer-Policy: no-referrer`。上游视频 CDN 普遍拒绝携带 `Referer` 的请求；如果反代、安全模板或 CDN 规则将该头覆盖为 `strict-origin-when-cross-origin` 等值，浏览器直连播放会出现 **HTTP 403**。

### 选项 A：Caddy（最简单，自动续期证书）

参考仓库内置的 [deploy/Caddyfile.example](../deploy/Caddyfile.example)：

```caddyfile
drama.example.com {
	encode zstd gzip
	reverse_proxy 127.0.0.1:3000 {
		# 为会话 Cookie 补充 Secure 标记（应用本身兼容局域网 HTTP，未硬编码 Secure）
		header_down Set-Cookie "(?i)(mingdrama\.session_token=[^;]+)" "$1; Secure"
	}
}
```

### 选项 B：Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name drama.example.com;

    # ssl_certificate / ssl_certificate_key 按你的证书路径配置

    # 为会话 Cookie 补齐 Secure 属性
    proxy_cookie_flags ~ secure;

    # 避免上游元数据或外部扩展冷启动触发 Nginx 默认 60s 504 超时
    proxy_read_timeout 150s;
    proxy_send_timeout 150s;

    # 兜底媒体代理关闭缓冲（仅白名单域名会命中此路由）
    location /api/media/proxy {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_request_buffering off;
    }

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### 选项 C：Nginx Proxy Manager（NPM）

1. **Details**：填写域名，`Scheme: http`，`Forward Hostname / IP` 填宿主机地址或容器名，`Forward Port: 3000`；建议关闭 **Cache Assets** 与 **Block Common Exploits**（防止误拦截带编码参数的搜索请求）。
2. **Custom Locations**：新增 `/api/media/proxy` 指向同一后端，在齿轮图标自定义配置中填入：
   ```nginx
   proxy_buffering off;
   proxy_request_buffering off;
   ```
3. **SSL**：启用证书、**Force SSL** 与 **HTTP/2 Support**。
4. **Advanced**（直接写顶层指令，不要再嵌套 `location / {}`）：
   ```nginx
   proxy_cookie_flags ~ secure;
   proxy_read_timeout 150s;
   proxy_send_timeout 150s;
   ```

### 使用 Cloudflare 时的注意事项

- **推荐「仅 DNS（灰云）」**：无 100 秒代理超时限制，且后端可直接获取访客真实 IP 用于登录防爆破限速。
- **若必须开启代理（小黄云）**：
  - Cloudflare 后台 **SSL/TLS** 必须选 **Full (strict)**（禁止使用 Flexible，否则会产生重定向循环或安全风险）；
  - 需在 Nginx / 反代侧配置 Cloudflare IP 段信任并读取 `CF-Connecting-IP` 还原真实客户端 IP，避免所有用户共享同一边缘 IP 触发登录限流误伤。

---

## 5. 部署后验收与首启加固

1. **健康检查**：
   ```bash
   curl -s http://127.0.0.1:3000/api/health
   # 预期返回：{"ok":true,"name":"MingDrama"}
   ```
2. **登录与响应头核对**：
   - 打开 `https://drama.example.com`，未登录应自动重定向至 `/login`。
   - 使用配置的超级管理员账号密码登录，在浏览器 DevTools → **Application → Cookies** 确认会话 Cookie 已带 `HttpOnly`（启用反代补全后同时带 `Secure`）。
   - 在 **Network** 中确认页面响应头为 `Referrer-Policy: no-referrer`。
3. **首启加固（推荐）**：
   - 确认超管已能正常登录后，可从 `.env` 或 Portainer 环境变量中**移除或置空 `MINGDRAMA_ADMIN_PASSWORD`**（超管账号仅在数据库不存在该用户时创建，后续重启不再读取明文初始密码；**请保留 `MINGDRAMA_ADMIN_USERNAME`**）。
4. **日常管理**：
   - 进入「管理后台」为家人/朋友新建账号，或按需开启「开放注册 + 邀请码」，以及启用/配置其他内置来源或自定义苹果 CMS 源。

---

## 6. 升级、回滚与数据备份

### 升级与回滚

- **Docker Compose**：
  ```bash
  # 如需锁定或回滚版本，在 .env 修改 MINGDRAMA_TAG=v0.2.0
  docker compose -f compose.prod.yaml pull
  docker compose -f compose.prod.yaml up -d
  ```
- **Portainer**：打开 Stack → **Editor**（如需锁版/回滚则改 `MINGDRAMA_TAG`）→ 点击 **Update the stack** 并开启 **`Re-pull image and redeploy`**。

数据库迁移会在新版本容器首次启动时自动执行。

### SQLite 数据备份与恢复

全部持久数据（用户、会话、观看记录、收藏、偏好、下载历史与系统配置）均保存在挂载卷 `/app/data` 内：

```bash
# 查看实际卷名（Compose/Portainer 会自动加项目名前缀，如 mingdrama_mingdrama-data）
docker volume ls | grep mingdrama-data

# 打包整目录备份（若启用了 WAL 模式，建议先短暂停机或对整目录打包，勿只拷单个 .db 漏掉 -wal/-shm）
mkdir -p /root/backups
docker run --rm \
  -v mingdrama_mingdrama-data:/data:ro \
  -v /root/backups:/backup \
  alpine:3.21 \
  tar -czf "/backup/mingdrama-data-$(date +%F-%H%M).tar.gz" -C /data .
```

恢复时先停止容器，再将对应 `.tar.gz` 解压回 `/data` 挂载卷并重启容器即可。

---

## 7. 可选外部扩展服务接口

本公开仓库与公共容器镜像保持纯 MIT，**不包含也不分发**任何第三方逆向签名实现；开箱即支持红果官网公开集及其他内置/自定义来源。

如果部署者需要自行实现并挂载兼容 [docs/source-spec.md §12](source-spec.md#12-可选外部签名服务接入规范jsonl-子进程协议)（JSONL 子进程行协议）的外部扩展服务：

1. 将自备的服务目录以**只读方式**挂载到容器 `/app/sdk-signer`（确保容器内 UID `1001` 具备读取权限）：
   ```yaml
   volumes:
     - mingdrama-data:/app/data
     - /path/to/your-signer:/app/sdk-signer:ro
   ```
2. 默认会自动探测 `/app/sdk-signer/dist/service.mjs`，也可通过 `MINGDRAMA_SDK_SIGNER` 指定入口路径；设为 `off` 强制停用。如需减少闲置重启冷启动，可配置 `MINGDRAMA_SDK_IDLE_MS`（毫秒，范围 `60000`–`3600000`，默认 `300000` 即 5 分钟）。
3. 切勿以非只读方式挂载外部代码目录，也不要修改主镜像非 root 运行权限。

---

## 8. 常见问题排查

| 现象 | 常见原因与处理 |
|---|---|
| 首次启动无法用超管密码登录 | 检查 `MINGDRAMA_ADMIN_PASSWORD` 长度是否 **≥ 8 位**（Better Auth 硬约束），查看容器日志 `docker logs mingdrama`。 |
| 浏览器播放视频报 HTTP 403 | 反代或 CDN 覆盖了 `Referrer-Policy` 头；检查浏览器 Network 响应头是否为 `no-referrer`。 |
| 登录提示请求过多 / 误触发锁定 | 若前置反代或 Cloudflare 代理，确认已正确传递 `X-Forwarded-For` / `CF-Connecting-IP`，避免全部访客被识别为同一 IP。 |
| 局域网 HTTP 下加密流解密较慢 | 非 HTTPS 上下文无硬件 WebCrypto，自动退回纯 JS Worker；建议配 HTTPS（内网可用自签/内网域名证书）。 |
| 容器健康检查失败或 OOM | 确认宿主机可用内存足够，并保留 `NODE_OPTIONS=--max-old-space-size=512`。 |
| 上游元数据/搜索异常（页面出现 `__ac_nonce` 挑战、`WEB_RISK_CONTROL`，或搜索接口返回 HTTP 444） | 服务器出口被上游风控识别；为容器设置 `MINGDRAMA_UPSTREAM_PROXY`（支持 http/https/socks5/socks5h），确认容器内可连通代理地址，并检查代理出口地区。 |
