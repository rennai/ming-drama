# Changelog

本文件记录 MingDrama（小明短剧）的版本变更，遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [语义化版本 2.0.0](https://semver.org/lang/zh-CN/)。

## [0.10.0] - 2026-12-22

### 新增
- 播放页清屏全屏自动横屏：窄屏设备清屏全屏时若当前视频为横屏（优先取已就绪 `<video>` 渲染尺寸、回退当前档位元信息，`src/lib/media/orientation.ts`）且未手动开横屏，自动进入横屏布局并尝试 Screen Orientation API 锁定横屏（全屏目标改为外层 `.bodyplay`，不支持方向锁的浏览器仍按容器查询旋转 90°）；退出全屏/清屏复位时自动解锁方向，手动横屏切换优先并清除自动态。新增单测 `orientation.test.ts`（横竖屏判定优先级与档位回退）。

### 修复
- 播放页投屏状态胶囊误报：iOS Safari 未连接电视时 `remote.state === "connecting"` 也会误报，胶囊展示条件改为仅在已连上电视/无线投屏目标（`isAnyCastActive`）时展示，不再出现「正在连接电视…」假状态。

### 变更
- 发版镜像回归单架构 `linux/amd64`（部分推翻 #76 双架构方案）：Release 流水线撤销分架构矩阵与 arm64 原生 runner，CI `docker-build` 检查同步回归单架构；「gate → build → merge 打标 → release」三阶段与 Trivy 扫描门禁不变，仅砍掉 arm64 以缩短构建时长、降低发版失败面（决策 #77）。ARM64 自托管用户改为按 `docs/deploy.md` 方式三自行源码构建，README、部署指南与 `compose.prod.yaml` 注释同步更新。

## [0.9.0] - 2026-12-21

### 新增
- 云端配对电视投屏接收端 `/tv`（隐藏路由，与播放页同套全屏黑底主题）：电视浏览器直开，用同账号登录后自动注册并以配对码绑定；电视端独立直连 CDN 拉流（加密流走软解高清）与自动连播，手机下发指令后可锁屏/切出；服务器仅中转控制信令（纯内存、按 userId 严格隔离），零视频流量。信令中枢 `src/lib/tv-cast.ts`：设备注册/保活/配对码与播放态上报，遥控命令队列（load/play/pause/seek/speed/quality/volume/stop），SSE 实时推送 + 增量拉取兜底；新增 API `/api/tv/devices`、`/api/tv/devices/[id]`、`/api/tv/devices/[id]/command`、`/api/tv/devices/[id]/stream`。
- 播放页投屏抽屉（`cast-sheet`）：探测 AirPlay / W3C RemotePlayback 原生投屏一键发起；直链复制供 DLNA 等外部播放器使用；加密流/软解档自动降级明文直链，仅加密无明文时提示走系统屏幕镜像兜底。
- 播放页红果同款窄屏布局：顶栏「< 第X集」+ 投屏/倍速/「更多（`⋮`）」抽屉（`more-sheet` 承载清晰度、横竖屏 90° 旋转、收藏/下载/详情）；左下剧名直达详情与可展开简介；右下精简收藏/下载轨；底部固定「选集」胶囊 + 清屏全屏按钮；手势改为单击暂停/播放、长按临时 2×。
- 软解自动播放策略处理：浏览器拦截有声自动播放时自动降级静音起播，`MediaEvents` 新增 `autoplayMuted` 回调供页面提示「点按恢复声音」，`MediaControls` 新增 `resumeAudio` / `isAudioSuspended`；电视端同协议提示。

### 变更
- 发版流水线镜像改单次构建双导出（buildx 多 exporter）：同时产出 docker 归档供 Trivy 离线扫描、按不可变 digest 直推 GHCR，扫描通过后由 merge 任务才打 semver 标签。修复 v0.8.0/v0.9.0 首发即败的两个问题：Trivy `--input` 不认 buildx 的 OCI tar（aquasecurity/trivy#5775 未支持，改用 docker 归档）；「构建两次再比对 digest」因 `no-cache-filters` 强制 runner 阶段重建、两次执行时间戳不同而必然不一致，不再可行。

### 测试
- 新增单测 `cast.test.ts`（投屏能力探测/直链降级）、`tv-cast.test.ts`（信令中枢注册/配对/命令队列）；e2e `tv-cast.spec.ts`（注册/配对/命令/SSE）与 `play.spec.ts` 红果布局断言同步更新。

## [0.8.0] - 2026-12-21

### 新增
- 逐跳 SSRF 安全校验取源 `safePublicFetch`（`src/lib/safe-fetch.ts`）：固定 `redirect: "manual"`，首跳与每一跳 3xx 目标都过 `assertPublicHttpUrl` 公网校验，杜绝重定向绕过；媒体代理、苹果 CMS 与自定义源统一接入，代理接口支持 Range 透传（断点续播/拖动不整段回源）。
- 媒体代理并发限制：同实例最多 2 路在流转发，超限返回 `PROXY_BUSY`（503），防止多端同时拖动打满上游。
- 播放器键盘快捷键（`src/lib/media/shortcuts.ts`）：空格播放/暂停、←→ 快退/快进、↑↓ 音量、`-`/`=` 倍速、F 全屏、P 画中画、M 静音；绑定可解析别名（驼峰/短横线），播放页接入。
- 注册防刷：IP 维度注册节流（429 返回 `retryAfterSec`）；邀请码在建号前原子预占使用数（失败自动回退），杜绝并发复用同一次邀请码；用户名 trim + 小写归一查重。
- 批量检查更新重构：按剧名主干/续作归组只查每组季号最高的一季（同级取集数多者），跨用户 5 分钟 TTL 缓存（固定数据模式跳过）、单轮上限 30 部，支持 `(source, seriesId)` 精确对；历史页与收藏日历同步收敛。
- 迁移 0007：`invite_codes`、`download_history(user,series)`、`favorites(user,created_at/public_date)`、`session(expires_at)` 常用查询补索引。

### 性能
- 软解 CENC AES-CTR 提速：worker 内改查表法原地解密（`aesCtr64InPlace`），消除逐 16 字节块的对象分配与拷贝，长片软解 CPU 占用下降。

### 变更
- CI 矩阵缓存 scope 改用 `PLATFORM_PAIR`（平台串斜杠替换），避免多 job scope 冲突；Release 流水线漏洞扫描改产 OCI tarball（`provenance=false`）供 Trivy 离线扫描，并在推送前校验扫描/推送两阶段 digest 一致，防止扫过的镜像与推上 GHCR 的不一致。

## [0.7.0] - 2026-12-20

### 新增
- 外部签名服务闲置退出可配置：`MINGDRAMA_SDK_IDLE_MS`（毫秒，夹在 60000–3600000 即 1–60 分钟，默认 300000），2G+ 机器可调大至 20–30 分钟减少冷启动；`.env.example` 与部署指南同步。
- 管理后台新增「外部签名服务」状态行（仅未锁定数据时显示）：运行状态（运行中/待命/降级中/冷却中/未启用）、闲置退出时长、缓存是否就绪与最近错误，可手动刷新；`/api/admin/config` 返回只读快照。
- 播放取链带浏览器原生 HEVC 支持信号：`/link` 接口新增 `nativeHevc` 参数，软解设备（`nativeHevc=false`）auto 档优先选 720P 降低软解体积与 CPU 开销（有高画质 H.264 档时仍优先硬解）；显式清晰度选择不受影响。

### 修复
- 并发取链失败原因互不串扰：签名库线路的失败原因与「仅 ByteVC2」标记从适配器实例字段改为单次取链的局部结果，一条取链的 ByteVC2 提示不再覆盖另一条的签名拒绝原因。
- 签名服务降级窗口策略：最近一次失败即进入降级窗口（与熔断冷却同长），期间公开集直接查官网分集列表快速走公开线路，不再为公开集冷等重握手；非公开集与「重试取链」仍照常尝试签名服务，成功后自动解除降级。

## [0.6.0] - 2026-12-17

### 新增
- 可选上游取源代理 `MINGDRAMA_UPSTREAM_PROXY`（新增 `src/lib/upstream-proxy.ts` 与单测）：支持 `http://`、`https://`、`socks5://`、`socks5h://`（可带用户名密码），仅作用于红果官网页面、sdk-glue 搜索沙箱全部外联与公开兜底接口、外部签名服务出站；视频 CDN 仍由浏览器直连不受影响。出站前经 media-guard 公网校验，自带 CONNECT/SOCKS5 握手、重定向跟随、超时与 gzip/br 解压。`.env.example`、`compose.yaml`、`compose.prod.yaml`、README 与部署指南同步。
- 播放失败「重试取链」支持穿透缓存：`/link` 接口新增 `refresh` 参数，清理本集签名库模型缓存后重新取链；前端重试按钮带 3 秒冷却防连点。

### 修复
- 红果官网风控识别与熔断：页面命中 `__ac_nonce`/`byted_acrawler`/TTGCaptcha 挑战时按 `WEB_RISK_CONTROL` 明确报错，详情页转可读文案；收藏日历与批量检查更新遇风控/429 立即熔断本轮，不再继续无效打官网（日历并发 4→2，检查更新请求间 350ms 节流），已达总集数的完结剧跳过更新检查。
- 分集编号表瞬态失败不进缓存（`TtlCache` 支持 `shouldCache`）；官网列表风控失效或出现混淆串时改走外部签名服务拿完整编号表，两路都失败才向上抛错；并发取表排队去重，分集表就绪后双查不再重复请求。
- 详情接口不再后台预取分集表/唤醒外部签名服务（避免纯浏览产生无效请求与冷启动浪费）；「查找下一季」改为点开弹层时懒加载，不再进详情页就发搜索请求。
- 播放页预取与切集在途请求去重（`linkInFlight`），下一集预热改为当前集起播就绪后再预取，避免失败时雪上加霜；预热 TTL 90s→8 分钟。

### 变更
- 取链缓存策略放宽：签名库模型缓存 2→15 分钟，点播按最多 8 集滑动窗口批量预取模型；官网分集编号表缓存 1→5 分钟，官网详情页缓存 1→5 分钟。
- 发版镜像从单架构 `linux/amd64` 扩展为 `linux/amd64` × `linux/arm64` 双架构 manifest list：Release 流水线改为分架构矩阵原生构建（arm64 用免费原生 runner）+ Trivy 扫描 + digest 合并三阶段，Release 附 manifest list digest；CI `docker-build` 同步矩阵化双架构并按平台隔离 gha 缓存（决策 #76）。

## [0.5.0] - 2026-12-12

### 新增
- 全来源「查找下一季」：新增通用续集发现层（`src/lib/source/sequel.ts`，剧名主干 + 中文/罗马/阿拉伯数字季号解析、续作候选排序、同剧归组键统一复用），苹果 CMS、河马、海外（ReelShort）、西饭等来源由返回空升级为按搜索自动找续作；红果并行取详情页 SSR 原生「相关作品」（无风控）与剧名主干搜索，去重排序后最多返回 12 部。
- 详情页「查找下一季」弹层体验优化：加载中显示「正在查找疑似续作…」不再闪空态；结果条目可点击直达续作详情页；状态文案细分（更新至 N 集 / 全 N 集 / 共 N 集 / 未知状态）。
- 红果目录条目支持从「共/全 N 集」文本提取总集数，状态信号判定收紧、不硬猜完结。
- 播放器窄屏触控目标与可读性放大：控件与字号加大、进度条热区扩至 32px、进度手柄常显、轨道文字加投影；宽屏保持紧凑原尺寸。

### 修复
- 红果官网搜索被字节客户端风控（裸请求返回 HTTP 444）导致持续失败：现于隔离 jsdom 沙箱中加载官网公共 sdk-glue.js 生成合规 msToken/a_bogus 后发起查询，403/444 自动重建会话重试一次；jsdom 转为生产依赖并进 `serverExternalPackages`，全部外联经 media-guard 把关、遥测域名静默拦截。
- 红果官网搜索失败不再静默吞掉，按错误类型记录日志便于排查。

## [0.4.0] - 2026-12-06

### 新增
- 播放页窄屏顶栏新增「详情」按钮，从首页「继续观看」等非详情入口进入也能一键直达剧集详情页。
- 设置 › 外观新增「字号大小」档位（标准/大字）：窄屏字号与触控尺度全面令牌化并整体上调对齐主流短剧 App，大字档再放大一档；偏好服务端持久化 + localStorage 缓存，刷新首帧同步不闪动。
- 首页/找剧页滚动位置恢复；播放页支持横竖屏 90° 旋转且跨集按剧记忆、窄屏纯黑 theme-color 与封面防闪。

### 修复
- 找剧页分页器按真实总页数与 hasMore 计算页码，并禁用尾页「下一页」按钮。

### 变更
- e2e 测试视频改为直接复制内置资产，移除 ffmpeg 死代码回退。
- 生产依赖审计修复：`argon2 → cross-env` 传递依赖 `cross-spawn` 经 pnpm override 升至 7.1.2，消除 1 个 critical + 2 个 high 供应链漏洞（Windows 命令注入），发版流水线安全审计关卡恢复通过。
- 发版流水线修复：ghcr 构建的 gha 层缓存会冻结 runner 层 apt 安全补丁（如 zlib1g CVE-2026-85091 修复版未生效），现每次发版强制重建 runner 阶段，Debian 安全补丁随发版刷新。
- 发版流水线 Actions 全面升级至 Node 24 运行时版本（checkout v7 / setup-node v7 / pnpm-action-setup v6 / docker login·build·metadata·buildx v4–v7 / gh-release v3），消除 Node 20 弃用警告。

## [0.3.0] - 2026-11-29

### 新增
- 新增开源自托管部署指南（`docs/deploy.md`），覆盖 Docker Compose、Portainer、源码构建、Caddy/Nginx/NPM HTTPS 反代及数据备份升级流程。
- 剧集封面下载期间新增整卡底色 + 斜向流光占位与 220ms 平滑淡入过渡（零额外 DOM 与重渲染，缓存命中不闪）。

### 优化
- 找剧页与目录接口引入前后端双层 SWR 缓存：前端共享 `meta`、列表与动态题材映射（首页与找剧页互通，来回切来源/题材或详情返回 0ms 秒开）；服务端在统一目录入口增加 3 分钟新鲜 / 20 分钟陈旧可用的 LRU+SWR 缓存，全面覆盖红果、西饭、河马、海外源与自定义源。
- 找剧页切换未缓存来源/题材时移除半透明旧列表，改为同构骨架屏展示并补充加载失败重试入口；`Card` 组件增加 `React.memo` 减少无效重渲染。
- 海外源（ReelShort）目录改为服务端每页 30 条切片分页并缓存首页书架数据，避免单次下发 100 张封面造成切换卡顿。

### 修复
- 修复剧集卡片骨架屏被 `.card .cv::after` 底部暗角渐变覆盖导致上半部分黑色渐变滚动、下半部分空白的 CSS 优先级冲突，并补充亮/暗双模式专属骨架屏令牌（`--skel-base` / `--skel-shine`）。
- 修复红果官网搜索空结果误标为失败的问题。

### 变更
- 清理公开主仓库中已停用的实验性 App 私有签名线与遗留脚本（`app-line.ts`、`sm3.ts`、`check-dup.mjs`、`check-codec-coverage.cjs`），同步精简技术文档以保持 MIT 公开库洁净。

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
