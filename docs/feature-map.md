# 功能对照表 — docs/feature-map.md

> 逐条对照 design.md 的硬约束、§5 的 57 个功能点、§7 的 4 项非功能要求，以及原型（design-demos/01-portal.html，12 个路由）上的全部可交互控件。条数以提交 f17e216 的文本为准；F-29（弹幕）已于 2026-11-27 删除（decisions #50），记在「五、不做清单」，其后的编号不前移。
> 状态只有两种：「已实现」，或「不做（注明 design.md 原文依据）」。
> 「测试」列给出 文件 › 用例名；全部为 fresh 运行可复现（pnpm test / pnpm test:e2e / pnpm exec playwright test --project=visual）。

## 一、硬约束（design.md §1，3 条）

| # | 条目 | 实现位置 | 测试 | 桌面入口 | 移动入口 |
|---|---|---|---|---|---|
| H1 | 强制登录：未登录一切页面与接口拒绝 | src/proxy.ts（proxy 中间件）；src/lib/api.ts › withAuth | tests/e2e/security.spec.ts › 强制登录 › 未登录访问全部页面路由被重定向到登录页 / 未登录访问全部 /api/* 被拒 401 | 未登录访问任意页 307→/login | 同（响应式同路由） |
| H2 | 服务器零视频流量：浏览器直连 CDN，服务器只取链发链 | src/app/api/series/[id]/link/route.ts（发链；加密档随地址附带 16 字节内容密钥，由浏览器本机解密 src/lib/media/cenc.ts）；src/app/api/media/proxy/route.ts（唯一字节转发口，白名单默认空） | tests/unit/cenc.test.ts(30)、cenc-ffmpeg.test.ts(3)、play-link.test.ts(6)；tests/e2e/security.spec.ts › 票据与公网校验 › …未登记域名不转发字节（404 PROXY_NOT_ALLOWED）；docs/live-smoke-report.md 取链直链 Range 探测 | 播放页/下载直接连 CDN | 同 |
| H3 | 服务器轻状态：无服务端下载队列/合并/转码；SQLite 单文件 | src/lib/db/client.ts（better-sqlite3+Drizzle，单文件）；下载为浏览器逐集直连 | tests/unit/fixtures.test.ts；tests/e2e/security.spec.ts › argon2/隔离用例（库操作均同步轻量） | — | — |

## 二、功能点（design.md §5，57 条）

### 5.1 认证与账号（4）

| # | 功能点 | 实现位置 | 测试 | 桌面入口 | 移动入口 |
|---|---|---|---|---|---|
| F-01 | 强制登录；登录/登出/登出所有设备 | src/app/api/auth/{login,logout,logout-all}/route.ts；src/app/login/login-client.tsx | tests/e2e/security.spec.ts › 会话失效 › 登出所有设备：/api/auth/logout-all 后该用户全部会话失效 | 侧栏「退出登录」；/login 表单 | 底部 Tab「我的」→「退出登录」 |
| F-02 | 个人资料：昵称、修改密码 | src/app/api/me/{profile,password}/route.ts；src/app/settings/page.tsx › 账号面板 | tests/e2e/security.spec.ts › 管理地址与管理接口被拒（改动经 403 通道验证权限面）；手工验收：设置页改名/改密 | 侧栏「个人设置」→ 账号 | 「我的」→「个人设置」→ 账号 |
| F-03 | 超管固定不可删除；注册默认关闭（开关+邀请码） | src/lib/bootstrap.ts（首启建号）；src/app/api/admin/users/[id]/route.ts（保护）；src/app/api/auth/register/route.ts；src/app/api/admin/invites/route.ts | tests/e2e/security.spec.ts › 超管保护 › 固定超管不可删除/禁用…；登录页注册入口仅开放注册时渲染 | 侧栏「管理后台」→ 系统配置 | 「我的」→「管理后台」 |
| F-04 | 安全基线：失败限速与短期锁定、会话过期、密码安全存储(argon2) | src/lib/auth-lock.ts；src/app/api/auth/login/route.ts；argon2 于 src/lib/db/auth.ts | tests/unit/auth-lock.test.ts(6 用例)；tests/e2e/security.spec.ts › 登录限速与锁定 / 会话失效(2 用例) / argon2 | 登录失败即触发 | 同 |

### 5.2 首页（5）

| # | 功能点 | 实现位置 | 测试 | 桌面入口 | 移动入口 |
|---|---|---|---|---|---|
| F-05 | 继续观看：Top N 横滑卡（封面+看到第 N 集+断点+一击续播）；查看全部 | src/app/page.tsx › 继续观看；src/components/cards.tsx › ContRow | tests/visual/visual.spec.ts › 36 默认态(home@390/820/1280)；tests/unit/fixtures.test.ts(种子数据) | 首页「继续观看」横滑列 + 查看全部 | 首页首屏（窄屏横滑） |
| F-06 | 热播推荐：焦点剧卡+缩略图切换+上一部/下一部 | src/app/page.tsx › HomeHero（独立推荐池 5 部剧，右下缩略图条 + 左右切换箭头，点击未选中切换焦点、再点已选中进详情，不自动轮播） | tests/visual/visual.spec.ts › 36 默认态(home@1280/820 零掩码) & 交互态 home-hero-switch；tests/e2e/browse.spec.ts › 首页桌面端 Hero 交互 | 首页 hero（宽屏专属） | 窄屏无 hero（原型如此），焦点内容经热播网格可达 |
| F-07 | 题材快捷入口、海报网格 | **不做（2026-11-29 用户决定删除，decisions #72；按题材筛选由找剧页 `/browse` 承接）** | — | — | — |
| F-08 | 随便看看：随机抽剧、不重复连抽、再抽一次 | **不做（2026-11-29 用户决定删除，decisions #72；原页尾入口与 `/api/random` 接口已移除）** | — | — | — |
| F-09 | 数据同源：首页/历史/播放页同一观看记录 | src/app/api/history/*（单一存储）；src/app/page.tsx 与 src/app/history/page.tsx 共读 | tests/e2e/security.spec.ts › A 写入的数据 B 全部读不到（写读一致）；visual home/history 默认态 | — | — |

### 5.3 发现·分类（5）

| # | 功能点 | 实现位置 | 测试 | 桌面入口 | 移动入口 |
|---|---|---|---|---|---|
| F-10 | 来源切换（红果核心+西饭/河马/海外源/自定义，受系统配置约束） | src/lib/source/index.ts（注册表按配置装载；listSources 带各来源的频道/题材/排序能力；getAdapterFromQuery 按请求参数选来源）；src/lib/source/xifan/index.ts、src/lib/source/hema/index.ts（规格 §10.1、§10.2）；src/app/browse/page.tsx › 顶部一级来源栏（.srcbar/.srctabs） | tests/e2e/security.spec.ts › 枚举（来源接口 401 面）；tests/e2e/browse.spec.ts › 顶部来源页签常驻展示；tests/unit/backup-sources.test.ts（西饭、河马取数） | 「找剧」顶部来源栏 | 同（页签区横向可滑） |
| F-11 | 目录线路/频道/榜单/动态题材筛选/完结状态筛选 | src/lib/source/hongguo/catalog.ts（分类页含 selectorList 题材与 hot_score_data 热度、7 个榜单页含新剧榜）；src/lib/source/hongguo/index.ts › HONGGUO_CHANNELS / HONGGUO_BOARDS；src/lib/source/adapter.ts › channels()/categories()/sorts()；src/app/browse/page.tsx › ftool 筛选区（超 20 项默认横滑+展开/收起） | tests/unit/catalog-filters.test.ts；tests/unit/backup-sources.test.ts；tests/e2e/browse.spec.ts › 频道、题材、榜单联动且列表随之变化；tests/visual/visual.spec.ts › 交互态 browse-cat / browse-rank-new；36 默认态(browse@820) | 「找剧」筛选面板 | 同 |
| F-12 | 排序与最新剧 | 红果官网分类与榜单不支持排序参数（decisions #58 去除倒序假排序），最新剧由「榜单 › 新剧榜」（/rank/new-drama）承接；保留适配器 sorts() 扩展口供未来真实排序来源使用 | tests/unit/catalog-filters.test.ts；tests/visual/visual.spec.ts › 交互态 browse-rank-new | 找剧 › 频道 › 榜单 › 新剧榜 | 同 |
| F-13 | 分页、列表缓存与降级显示（已移除找剧页无效「换一批」） | src/app/browse/page.tsx › pgbar；src/app/api/catalog/route.ts(失败降级 failed:true)；src/lib/source/ttl-cache.ts › TtlCache（120 秒缓存） | tests/visual/visual.spec.ts › 36 默认态(browse) | 找剧 › 页码 | 同 |
| F-14 | 打开官网=新标签页打开来源官网 | src/app/browse/page.tsx › 顶部来源栏右侧「打开官网」；src/lib/source/adapter.ts(site 字段) | tests/e2e/security.spec.ts › 来源页面入口 › 页首「打开官网」新标签页打开来源官网 | 找剧来源栏右侧「打开官网」 | 同 |

### 5.4 搜索（4）

| # | 功能点 | 实现位置 | 测试 | 桌面入口 | 移动入口 |
|---|---|---|---|---|---|
| F-15 | 多来源并发搜索、逐源上屏、相关度排序、加载更多 | src/app/api/search/route.ts(Promise.allSettled)；src/app/search/page.tsx | tests/visual/visual.spec.ts › 交互态 search-results；36 默认态(search×3) | 侧栏「搜索」 | 底部 Tab「搜索」 |
| F-16 | 搜索历史（点词回填、单条删除、清空）；联想词 | src/app/api/me/search-history/route.ts；src/app/search/page.tsx | tests/e2e/security.spec.ts › 隔离用例（搜索历史按用户隔离）；visual 交互态 search-suggest | 搜索页历史行 | 同 |
| F-17 | 链接/ID 解析粘贴 | src/app/search/page.tsx › 粘贴链接或 ID 解析（Clipboard API→series_id 提取） | 手工验收（剪贴板权限浏览器侧）；入口在搜索默认页 | 搜索页「链接/ID」行 | 同 |
| F-18 | App 搜索兜底与上新补搜（服务端） | src/lib/source/hongguo/index.ts › search 无结果兜底；src/lib/source/hongguo/app-line.ts › attemptAppSearch | docs/live-smoke-report.md（官网搜索通过；App 线受签名可重构性限制，见 decisions） | 服务端行为 | 同 |

### 5.5 剧集详情（6）

| # | 功能点 | 实现位置 | 测试 | 桌面入口 | 移动入口 |
|---|---|---|---|---|---|
| F-19 | 元信息：封面/来源/集数/简介展开收起/完结状态/锁定集提示 | src/app/series/[id]/page.tsx；src/app/api/series/[id]/route.ts（来源按 ?source= 选：src/lib/source/index.ts › getAdapterFromQuery；页面跳转与请求经 src/lib/client.ts › withSource 带来源，routeId 还原剧号编码；规格 §10.3） | tests/visual/visual.spec.ts › 交互态 series-desc；36 默认态(series×3)；tests/e2e/browse.spec.ts › 详情接口按 ?source= 选来源；tests/unit/client-helpers.test.ts | 任意剧集卡片点击 | 同（mhero 大封面形态） |
| F-20 | 公开数据只读展示（评分/点赞/首次公开；评分人数取回不展示） | src/app/api/series/[id]/route.ts(publicData)；src/lib/source/hongguo/series.ts › fetchPublicDetails；series 页 › dmeta | tests/unit/hongguo-public-data.test.ts(4)；docs/live-smoke-report.md › 剧集详情 | 详情页 dmeta | 同 |
| F-21 | 选集网格：锁定禁用/观看标记/手动选择模式（「选择」开关：点选单集、按住滑动画选段，再点一次清空） | src/components/cards.tsx › EpGrid/EpSelectBar | tests/visual/visual.spec.ts › 交互态 series-range | 详情 › 选集 | 同 |
| F-22 | 立即播放/下载选中（选择模式勾选集后直接按所选清晰度逐集下载，无选集时提示） | series 页 › downloadSel；src/components/cards.tsx › EpSelectBar | tests/visual/visual.spec.ts › 36 默认态(series)；手工验收：勾选后直接发起 | 详情左列按钮(宽)/大按钮(窄) | mact 大按钮+清晰度 chips |
| F-23 | 收藏（写服务端） | src/app/api/favorites/route.ts；series 页/播放页收藏按钮 | tests/e2e/security.spec.ts › 隔离用例；visual 交互态（收藏态在 play-locked 等截图可见） | 详情/播放页「收藏」 | 同 |
| F-24 | 查找下一季（疑似续作，点击播放） | src/app/api/series/[id]/sequel/route.ts；series 页 › 下一季抽屉 | 手工验收；实现位置 src/lib/source/hongguo/index.ts › sequel | 详情「下一季」 | 同 |

### 5.6 播放（9）

| # | 功能点 | 实现位置 | 测试 | 桌面入口 | 移动入口 |
|---|---|---|---|---|---|
| F-25 | CDN 直连播放（无 Referer）、断点续播、自动连播跳锁定集；红果全剧集可播（完整分集表与播放模型取自签名库线路；取链顺序：签名库线路 → 官网直链 → 官网兜底 → 旧 App 链，加密流本机解密；官网页面只列公开的前几集时不标锁定，线路未安装时标明原因） | src/app/play/[seriesId]/[ep]/page.tsx(video referrerPolicy=no-referrer、断点 seek、ended→nextPlayable)；src/lib/media/use-play-source.ts（加密流本机解密、主地址慢换备用地址）；src/lib/source/hongguo/index.ts（分集编号、锁定判定、取链顺序、预先备编号表）、sdk-client.ts、sdk-model.ts；sdk-signer/（独立进程，取分集表与模型）；src/app/api/history/progress/route.ts | tests/unit/hongguo-play-chain.test.ts(26)；tests/unit/sdk-client.test.ts(12)；sdk-signer/test/protocol.test.ts(22)；docs/live-smoke-report.md「取链(签名库线路·非公开集)」通过 | 隐藏页 /play/[sid]/[ep] | 同（全屏沉浸形态） |
| F-26 | 清晰度：auto 逐档回退/720P/1080P/老电脑 H.264；带密钥的加密档照常可选，没密钥的加密档与 ByteVC2 跳过 | src/lib/quality.ts(selectVariant)；src/lib/play-link.ts（取链接口选档）；play 页清晰度面板 | tests/unit/quality.test.ts(8 用例)；tests/unit/play-link.test.ts(6)；tests/unit/hongguo-play-chain.test.ts(26)；visual 交互态 play-quality | 播放页「自动」按钮 | 窄屏右列「自动」 |
| F-27 | 控制：进度条/倍速/音量/静音/全屏/双击全屏/画中画/自动隐藏 | play 页 svbar/pvfoot/pvrail + 视频事件 | tests/visual/visual.spec.ts › 36 默认态(play@390 PASS, 交互态 play-sheet/speed) | 宽屏 svbar 常驻 | 窄屏点按显隐 |
| F-28 | 快捷键（空格/方向键/S/D/F/P，可改键）；长按 2 倍速 | play 页 onKey(prefs.shortcuts 可改)；onDown/onUp 长按计时 | tests/visual/visual.spec.ts › 36 默认态(play)；设置页「快捷键自定义」抽屉 | 键盘直接可用 | 触屏长按 |
| F-30 | 画质增强 | **不做（2026-11-28 用户决定删除，decisions #68；原死组件 `src/components/video-enhancement.tsx` 已移除）** | — | — | — |
| F-31 | 解码：原生优先，浏览器原生解不了 HEVC 时自动软解（@libmedia/avplayer：库原样摆放为静态资源、运行时加载，wasm 解码器自托管；库与解码器走带内容指纹的地址、永久缓存，只在第一次或更新后下载）；原生播放失败自动改走软解；ByteVC2 无方案明确提示 | src/lib/media/hevc.ts（判定）、soft-player.ts（库 → 播放控制面）、media-controls.ts；play 页（mediaRef 控制面、soft 状态机、失败浮层「重试播放」）；scripts/stage-soft-player.mjs、soft-player-revision.mjs（内容指纹、稳定入口）；next.config.ts（重写规则与永久缓存头）；src/proxy.ts（/software/ 放行）；public/software/avplayer（解码器 + NOTICE.txt） | tests/unit/hevc.test.ts(4)、soft-player.test.ts(12)、soft-player-revision.test.ts(5)；tests/e2e/security.spec.ts › 软解库与解码器是公开静态资源；tests/unit/quality.test.ts › 仅剩 bytevc2 无可播源；手工验收：无原生 HEVC 的 Chromium 走软解播放/续播/跳转/倍速（2026-11-26）；visual 交互态 play-locked | 播放页失败浮层 | 同 |
| F-32 | 预热下一集（preload） | play 页 preload effect（提前取链）；顶栏开关 | tests/visual/visual.spec.ts › 36 默认态(play@1280 宽屏 svtop 开关) | svtop「预热下一集」 | pvtop「连播」同排 |
| F-33 | 播放失败恢复：重试取链/降清晰度/重试解密/重试软解；取链、解密、软解失败都在画面里说明原因 | play 页 playfail 浮层（按失败类型给出「重试取链 / 重试解密 / 重试播放」）+ onError 自动切软解 | tests/visual/visual.spec.ts › 交互态 play-locked(失败浮层一致) | 失败浮层按钮 | 同 |
| F-34 | 顶栏开关：自动连播、预热下一集 | play 页 svtop/pvtop spill 开关 | tests/visual/visual.spec.ts › 36 默认态(play@1280) | svtop 两枚开关 | pvtop「连播」 |

### 5.7 历史播放（7）

| # | 功能点 | 实现位置 | 测试 | 桌面入口 | 移动入口 |
|---|---|---|---|---|---|
| F-35 | 记录行=一部剧（封面/看到第 N 集/断点/最近观看/已看完/红点） | src/app/api/history/route.ts；src/app/history/page.tsx | tests/e2e/security.spec.ts › 隔离用例；visual 36 默认态(history@390 PASS) | 侧栏「历史播放」 | 「我的」→「历史播放」 |
| F-36 | 一击续播（并清红点） | src/app/api/history/progress/route.ts(redDots 抵扣)；history 页续播按钮 | visual 36 默认态(history)；手工验收：续播后红点清 | 行内「续播」 | 同 |
| F-37 | 批量检查更新（范围偏好记忆/检测进度） | src/app/api/history/check-update/route.ts(scope；按各条记录自己的来源取详情)；history 页检查更新 + prefs.checkUpdateScope | tests/visual/visual.spec.ts › 交互态 history-filter；手工验收：范围偏好保存 | 行顶「检查更新」 | 同 |
| F-38 | 进度筛选（全部/未看完/已看完）、折叠低季 | history 页筛选 chips；scope=exclude-low | tests/visual/visual.spec.ts › 交互态 history-filter | 行顶筛选 | 同 |
| F-39 | 同剧分组（确认归组/独立显示/恢复自动） | src/app/api/history/group/route.ts；history 页「更多」抽屉 | tests/e2e/security.spec.ts › 隔离(分组决策按用户)；手工验收：归组后行标记 | 「更多」抽屉 | 同 |
| F-40 | 单条检测（含续作）、单条移除（仅记录） | check-update(seriesIds)；history DELETE | tests/e2e/security.spec.ts › 隔离用例（移除仅影响本人）；手工验收 | 「更多」抽屉/行内移除 | 同 |
| F-41 | 新集提醒：打开检查+轮询+Web Notification | history 页 useEffect(首查+5 分钟轮询+Notification) | 手工验收（授权后通知弹出）；代码路径 src/app/history/page.tsx | 打开历史页即生效 | 同 |

### 5.8 收藏与上新（3）

| # | 功能点 | 实现位置 | 测试 | 桌面入口 | 移动入口 |
|---|---|---|---|---|---|
| F-42 | 收藏列表（取消收藏、播放、移除） | src/app/api/favorites/route.ts；src/app/favorites/page.tsx | tests/e2e/security.spec.ts › 隔离用例；visual 36 默认态(favorites@390 PASS) | 侧栏「收藏与上新」 | 「我的」→「收藏与上新」 |
| F-43 | 上新日历（按月/按日分组/待提供区/收录统计） | src/app/api/favorites/calendar/route.ts；favorites 页日历区 | tests/visual/visual.spec.ts › 36 默认态(favorites)；docs/live-smoke-report.md(公开日期来自上游) | 收藏页日历区 | 同 |
| F-44 | 收藏数据写自详情/播放页；首次公开日期来自公开数据 | favorites POST（按 body.source 选来源回填 releaseDates）；favorites/calendar（按各条收藏的来源） | tests/e2e/security.spec.ts › 隔离用例；手工验收：收藏后日历出现 | 详情「收藏」 | 同 |

### 5.9 下载（5）

| # | 功能点 | 实现位置 | 测试 | 桌面入口 | 移动入口 |
|---|---|---|---|---|---|
| F-45 | 下载触发（选中/本集/后5/后10/至末集）→服务端取链→浏览器逐集下载 | src/app/api/series/[id]/download/route.ts；series 页下载抽屉 | tests/e2e/security.spec.ts › 隔离用例（下载记录按用户）；手工验收：多集发起 | 详情「下载选中」抽屉 | 同 |
| F-46 | 清晰度选择；明文档与带密钥的加密档都可下载（加密的先在本机解密再保存，主地址慢换备用地址）；ByteVC2 档不可下载并提示 | download route(公网校验+fixtures ByteVC2 提示；随下载项返回 key/backupUrl)；downloadLinks(ok=false reason)；src/lib/media/save.ts（播放页与详情页共用的保存） | tests/unit/media-save.test.ts(4)；tests/unit/hongguo-play-chain.test.ts › 下载项带密钥；手工验收：浏览器批量下载 10 集、ffmpeg 逐个校验（2026-11-26）； tests/unit/fixtures.test.ts › 锁定集不可播；下载历史页失败原因展示 | 下载抽屉清晰度 chips | 同 |
| F-47 | 文件命名：服务端按模板生成（剧名/集/标题变量） | src/lib/filename.ts(renderFileName)；download route | tests/unit/sm3-filename.test.ts › 模板 2 用例 | 个人设置模板 + 下载抽屉 | 同 |
| F-48 | 整剧资料文件 | **不做（2026-11-28 用户决定删除，decisions #64；原接口与按钮已移除）** | — | — | — |
| F-49 | 下载历史页（每笔取链/发起记录、按剧筛选、可清除；无队列/暂停/重试） | src/app/api/downloads/route.ts；src/app/downloads/page.tsx | tests/e2e/security.spec.ts › 隔离用例；visual 36 默认态(downloads) | 侧栏「下载历史」 | 「我的」→「下载历史」 |

### 5.10 个人设置（5）

| # | 功能点 | 实现位置 | 测试 | 桌面入口 | 移动入口 |
|---|---|---|---|---|---|
| F-50 | 外观：主题(跟随/浅/深)（语言切换与海报大小已于 2026-11-28 删除，decisions #68） | src/components/providers.tsx(theme 应用)+settings 页；主题令牌组深色为基线、浅色经 html.theme-light 统一翻转（decisions #57） | tests/visual/visual.spec.ts › 交互态 settings-theme-chip；手工验收：主题切换即时生效 | 侧栏「个人设置」 | 「我的」→「个人设置」 |
| F-51 | 播放：默认清晰度/倍速步长/快捷键自定义 | src/app/api/me/prefs/route.ts；settings 页播放面板；play 页面板 | tests/visual/visual.spec.ts › 36 默认态(settings)；手工验收：改默认清晰度后新取链生效 | 设置 › 播放 | 同 |
| F-52 | 下载：文件命名模板 | settings 页下载面板 → prefs.downloadTemplate | tests/unit/sm3-filename.test.ts | 设置 › 下载 | 同 |
| F-53 | 账号：修改昵称/密码、登出所有设备 | src/app/api/me/{profile,password}/route.ts；settings 账号面板 | tests/e2e/security.spec.ts › 会话失效(登出相关)；手工验收 | 设置 › 账号 | 同 |
| F-54 | 通知：新集提醒开关 | settings 通知面板 → prefs.notifyNewEp；history 页读取 | tests/visual/visual.spec.ts › 36 默认态(settings) | 设置 › 通知 | 同 |

### 5.11 管理后台（4）

| # | 功能点 | 实现位置 | 测试 | 桌面入口 | 移动入口 |
|---|---|---|---|---|---|
| F-55 | 用户管理：列表/搜索/排序/新建/改名/重置密码(踢会话)/启禁/删除(清数据)+保护 | src/app/admin/layout.tsx（服务端角色守卫）；src/app/api/admin/users{,/[id]}/route.ts；src/app/admin/users/page.tsx（TanStack Table 排序 + 独立 .modal 弹层） | tests/e2e/security.spec.ts › 超管保护/会话失效/角色拦截/管理后台功能与多端交互 | 侧栏「管理后台」 | 「我的」→「管理后台」 |
| F-56 | 系统配置：内置来源开关/自定义源(苹果CMS 增删改测试启停)/默认清晰度(生效)/热搜词/开放注册+邀请码管理（已移除假服务器代理） | src/app/api/admin/{config,custom-sources,invites}/route.ts；src/app/api/me/prefs/route.ts（读取系统默认清晰度）；admin 页配置面板与邀请码弹层 | tests/e2e/security.spec.ts › 公网校验/开放注册/邀请码不误烧与默认清晰度生效/管理后台弹层与搜索 | 管理后台 › 系统配置 | 同 |
| F-57 | 公告管理 | **不做（2026-11-28 用户决定删除，decisions #67；原表、接口、登录页公告条与管理面板一并移除）** | — | — | — |
| F-58 | 统计面板 | **不做（design.md 原文依据：§5.11「（二期可选）统计面板」；§9 待决策「二期可选项排期」）** | — | — | — |

### 5.12 安装到主屏（4 项表格行，归入 F-59～F-62 附注行）

| # | 功能点 | 实现位置 | 测试 | 桌面入口 | 移动入口 |
|---|---|---|---|---|---|
| F-59 | 应用清单 manifest（name/short_name MingDrama、standalone、主题色/背景色取原型令牌、192/512+maskable 图标按 ming-drama-icon-<尺寸>.png 命名） | src/app/manifest.ts；public/icons/*（scripts/generate-icons.mjs 生成并入库） | tests/e2e/security.spec.ts › 登录页/清单/图标/健康检查放行（含 name/display/maskable 断言） | 浏览器安装为窗口应用 | Android Chrome/iOS Safari 添加到主屏 |
| F-60 | 添加到主屏（仅凭 manifest，无需 Service Worker） | 同上（不引入 SW，符合 tech-stack 约定） | 同上 | 浏览器地址栏安装 | 同 |
| F-61 | iOS 适配：apple-touch-icon、启动画面色、独立窗口形态 | src/app/layout.tsx(metadata.icons.apple + appleWebApp)；public/apple-touch-icon.png(180×180) | tests/e2e/security.spec.ts › 登录页/清单/图标/健康检查放行(apple-touch-icon 200) | — | iOS 主屏独立窗口 |
| F-62 | 安装态登录态（cookie 保留；iOS 独立窗口首登一次） | 会话 cookie 30 天滚动续期（src/lib/db/auth.ts session） | tests/e2e/security.spec.ts › 会话失效用例（会话存活语义） | — | iOS 主屏首次需登录 |

## 三、非功能要求（design.md §7，4 条）

| # | 条目 | 实现位置 | 测试/证据 |
|---|---|---|---|
| N1 | 性能/容量：零视频流量；元数据接口支撑数十并发 | 下载/播放均直连 CDN | tests/e2e/security.spec.ts › 50 并发 30 秒（desktop: 29799 请求 failures=0 p95=61ms；mobile: 31427 请求 failures=0 p95=55ms） |
| N2 | 安全：强制登录/会话过期/防爆破/HTTPS/argon2/票据绑定用户/SSRF 校验 | proxy.ts、auth-lock.ts、media-ticket.ts、media-guard.ts | tests/e2e/security.spec.ts 全套 17 用例 ×2 项目；tests/unit/{auth-lock 6,media-guard 11,media-ticket 7}.test.ts 共 24 用例。HTTPS 由反代终结（Dockerfile/compose 暴露 HTTP，生产置于 HTTPS 反代后） |
| N3 | 兼容：现代桌面与移动浏览器；响应式两形态；HEVC WASM 兜底；ByteVC2 提示 | 容器查询断点 761px；wasm 兜底；playfail 提示 | tests/visual/visual.spec.ts › 760/761 断点用例；交互态 play-locked |
| N4 | 许可：项目 MIT | LICENSE(MIT)；docs/source-spec.md（行为重写依据）；scripts/ 重复代码检测（详见完成审计 #7） | pnpm licenses list --prod 无 GPL/AGPL/SSPL；@libmedia/avplayer 为 LGPL-3.0 库依赖（弱著佐权，与 MIT 兼容，未修改其源码，见 decisions） |

## 四、原型 12 路由可交互控件清单

控件样式与位置与原型一致；新增控件（原型未画而 design.md 要求）标 ★ 并登记 docs/ui-deltas.md。

### /login（登录）
| 控件 | 行为 | 测试 |
|---|---|---|
| 用户名输入 | 预填演示账号名 | visual login@390（掩码：密码预填差） |
| 密码输入 | 安全输入；回车登录 | e2e 登录相关用例 |
| 登 录 按钮 | 走限速锁定的登录包装路由 | e2e › 登录限速与锁定 |
| 开放注册入口 ★（仅开放注册开启时渲染） | 注册表单（邀请码校验） | e2e › 开放注册语义(2 用例)（默认关闭被拒 REGISTRATION_CLOSED / 开启后可注册并登录） |

### /（首页）
| 控件 | 行为 | 测试 |
|---|---|---|
| hero 立即播放 | 进 /play | visual home@1280 |
| hero 详情·选集 | 进 /series/[id] | 同 |
| hero 缩略图×5 + 左右切换箭头 | 点击未选中/箭头切换焦点剧；再次点击已选中项进 /series/[id] | visual home@1280/820 & home-hero-switch；e2e browse.spec.ts |
| 继续观看卡片×N + 查看全部 | 续播/跳历史 | visual home@390 PASS |
| 热播短剧 Tab(真人/最新/漫剧/AI) | 切换列表 | visual home@820 |
| 更多 | 跳找剧 | 同 |
| 海报卡×N | 进详情 | 同 |

### /browse（找剧）
| 控件 | 行为 | 测试 |
|---|---|---|
| 顶部来源栏（.srcbar/.srctabs） | 一级来源切换（受系统配置约束；切换后重置频道/题材与页码） | e2e browse.spec.ts › 顶部来源页签常驻展示；visual browse@820 |
| 来源栏右侧「打开官网」 | 新标签页打开当前来源官网 | e2e security.spec.ts › 页首「打开官网」新标签页打开来源官网 |
| 频道 chips（红果：真人/漫剧/AI/榜单） | 切换频道，联动第二行题材或榜单 | visual 交互态 browse-cat / browse-rank-new；e2e browse.spec.ts |
| 题材 / 榜单 chips | 红果分类频道动态展示官网题材（爱情/年代/逆袭…），榜单频道展示 7 个真实榜单（含新剧榜）；西饭 8 分类、河马 126 分类；超 20 项默认横滑并可展开/收起 | visual 交互态 browse-rank-new；e2e browse.spec.ts；unit catalog-filters.test.ts |
| 状态 chips（全部/完结/连载） | 当前页本地过滤（无匹配时显示空态提示） | visual browse@820 |
| 海报卡×N | 进详情 | visual browse@820 |
| 分页 ‹ 1 2 3 › | 翻页 | visual browse@820 |

### /search（搜索）
| 控件 | 行为 | 测试 |
|---|---|---|
| 搜索框+按钮 | 多来源并发搜索 | visual 交互态 search-results |
| 搜索历史 chip+单删+清空 | 回填/删除/清空 | e2e 隔离；visual search@390 |
| 热门搜索 chips | 回填并搜索 | visual search@390 |
| 联想词 chips | 输入联想 | visual 交互态 search-suggest |
| ★ 粘贴链接/ID 解析 | 剪贴板解析 | 手工验收 |
| 结果海报卡 | 进详情 | visual search-results |

### /series/[id]（详情）
| 控件 | 行为 | 测试 |
|---|---|---|
| 返回按钮 | history back | visual series@390 |
| 宽屏左栏：播放/下载选中·清晰度/收藏 | 主操作 | visual series@1280 |
| 立即播放/续播大按钮 | 进播放页 | visual series@390 PASS |
| 收藏/下载选中/下一季 行按钮 | 同操作（窄屏） | visual series@390 PASS |
| 简介展开/收起 | clamp 切换 | visual 交互态 series-desc |
| 锁定集提示条 | 提示 ByteVC2 语义 | visual series@390 PASS |
| 「选择」开关 + 选集网格手动选择（点选/按住滑动画选段） | 范围选择 | visual 交互态 series-range |
| 选集网格（锁定禁用/看过标记） | 进播放页 | visual series@390 PASS |
| 「选择」勾选 + 清晰度 chips + 下载选中（直接发起） | 浏览器逐集下载 | e2e 隔离（记录写入）；visual 交互态 series-range |

### /play/[sid]/[ep]（播放，隐藏页）
| 控件 | 行为 | 测试 |
|---|---|---|
| 返回（pvtop/svtop） | 回详情 | visual play@390 PASS |
| 连播/自动连播开关 | 自动连播 | visual play@1280 |
| 预热下一集开关 | 预取 | visual play@1280 |
| 右列：收藏/下载/选集/倍速/清晰度 | 各面板 | visual 交互态 play-sheet/speed/quality |
| 进度条（可点跳转）+时间 | seek | visual play@390 PASS（静态 53% 一致） |
| 宽屏 svbar：播放/下一集/音量/PiP/全屏 | 控制 | visual play@1280 |
| 选集面板（egrid 锁定禁用+收起） | 切集 | visual 交互态 play-sheet |
| 失败浮层：重试取链/返回详情 | 恢复 | visual 交互态 play-locked |
| playinfo 操作行（收藏/下载选中/剧集详情） | 宽屏 | visual play@1280 |
| ★ 清晰度面板画质增强开关 | WebGL 增强 | 手工验收 |
| 长按画面 2 倍速 / 双击暂停 / 纵滑切集（窄屏） | 手势 | 手工验收 |

### /history（历史播放）
| 控件 | 行为 | 测试 |
|---|---|---|
| 筛选 chips（全部/未看完/已看完） | 过滤 | visual 交互态 history-filter |
| 检查更新按钮 | 批量检测+红点 | visual history@1280（掩码外） |
| 续播/重温按钮 | 进播放页 | visual history@390 PASS |
| 移除按钮 | 仅删记录 | e2e 隔离 |
| ★ 底部更多入口+抽屉（范围偏好/单条检测/归组） | 高级操作 | 手工验收（掩码 ui-deltas） |

### /favorites（收藏与上新）
| 控件 | 行为 | 测试 |
|---|---|---|
| 收藏海报卡+移除 | 进详情/取消收藏 | visual favorites@390 PASS |
| 上新日历行（缩略图点击进详情） | 按日分组 | visual favorites@390 PASS |
| 收录统计文案 | 统计展示 | 同 |

### /downloads（下载历史）
| 控件 | 行为 | 测试 |
|---|---|---|
| 筛选 chips（全部/按剧） | 过滤 | visual downloads@390 |
| 清除记录（筛选态=清除该筛选） | 删除记录 | e2e 隔离（记录按用户） |
| 行缩略图 | 进详情 | visual downloads@390 |

### /settings（个人设置）
| 控件 | 行为 | 测试 |
|---|---|---|
| 主题/语言/海报大小 chips | 外观即时生效 | visual 交互态 settings-theme-chip |
| 默认清晰度/倍速步长 chips | 播放偏好 | visual settings@390 |
| ★ 快捷键自定义抽屉 | 改键持久化 | 手工验收 |
| 文件命名模板输入 | 模板保存 | unit 模板用例 |
| 新集提醒开关 | 通知偏好 | visual settings@390 |
| 改名/修改密码/登出所有设备 | 账号操作 | e2e 会话用例 |

### /admin/users|config（管理后台，两地址同页双面板）
| 控件 | 行为 | 测试 |
|---|---|---|
| 用户搜索按钮+输入+排序 | 用户名/昵称回车搜索、收起自动重置、TanStack 排序 | e2e 管理后台弹层与搜索；visual admin@1280/820/390 |
| + 新建用户弹层 | 独立 `.modal` 弹层建号（密码遮罩、宽屏居中/窄屏底抽屉） | e2e 管理后台弹层与搜索 |
| 行内 编辑/重置密码/禁用/启用/删除 | 独立 `.modal` 表单与危险确认（改密踢会话、删号清数据） | e2e 超管保护/会话失效/管理后台功能 |
| 内置来源开关 chips（西饭/河马/海外源） | 来源可用性 | visual 交互态 admin-source-chip |
| 开放注册/要求邀请码 开关 + 管理邀请码弹层 | 注册策略与邀请码生成/复制/停用 | e2e 开放注册/邀请码不误烧用例 |
| 默认清晰度 / 热搜词 行 | 配置保存（默认清晰度对未设偏好用户生效） | e2e 邀请码与默认清晰度用例 |
| 自定义源 增删改/测试/启停 行 | 苹果 CMS 源管理（含已有源编辑、测试与删除确认） | e2e 公网校验（内网源拒绝） |

### /mine（我的）
| 控件 | 行为 | 测试 |
|---|---|---|
| 头像行+退出登录 | 登出 | e2e 会话用例 |
| 入口行×4（历史/收藏/下载/设置） | 路由 | visual mine@390 PASS |
| 管理后台行（仅超管） | 路由 | e2e 角色拦截（非超管隐藏+重定向） |
| 页尾 MingDrama · MIT · 零视频流量 文案 | 标识 | visual mine@390 PASS |

### 侧栏（宽屏）/底部 Tab（窄屏）
| 控件 | 行为 | 测试 |
|---|---|---|
| 侧栏：首页/找剧/搜索/我的区 4 项/管理后台(超管)/退出登录/用户块 | 路由+登出 | visual 760/761 断点用例；home@1280 |
| 底部 Tab：首页/找剧/搜索/我的 | 路由 | visual 760/761 断点用例（760 显示/761 隐藏） |

## 五、不做清单（含依据）

| 项 | 依据 |
|---|---|
| 统计面板（F-58） | design.md §5.11「（二期可选）」；§9 待决策「二期可选项排期」 |
| 评论与弹幕（整剧剧评、本集评论、弹幕层与弹幕设置） | 2026-11-27 用户决定整体删除（decisions #50）；design.md §5.6、§8。原 F-29 与 decisions #28 里「评论输入保留外观、提交提示二期」的安排随之作废 |
| 整剧资料文件下载（F-48） | 2026-11-28 用户决定删除（decisions #64）；design.md §8。原 `/api/series/[id]/text-export` 接口与详情页选集工具条「资料文件」按钮一并移除 |
| 公告管理（F-57）与假服务器代理 | 2026-11-28 用户决定删除（decisions #67）；design.md §5.11、§8。原 `announcements` 表、`/api/admin/announcements`、`/admin/announcements`、登录页公告条与 `server_proxy` 配置一并移除 |
| 海报大小、语言切换与画质增强（F-30/F-50 部分） | 2026-11-28 用户决定删除（decisions #68）；design.md §5.6、§5.10、§8。原空壳 `posterSize`、半成品 `lang`/`EN_DICT`、未引用组件 `video-enhancement.tsx`、孤儿偏好字段 `autoNext`/`preloadNext` 及 5 个未用生产依赖一并移除 |
| 站内发表评论 | design.md §8 范围外「站内发表评论（二期再议）」；评论输入框已随评论功能一并删除，不再保留外观 |
| Service Worker/离线/Push | design.md §5.12「明确不做」 |
| 付费/广告/UGC/服务端转码队列等 | design.md §8 范围外；migration.md §13 不迁移清单 |
