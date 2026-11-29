# 红果取源层行为规格 — docs/source-spec.md

本文是本仓库对第三方源仓库（hongguo-drama，GPL-3.0）**取源层行为**的独立规格记录，用于 MIT 许可下的按行为重写。全文为自己的语言与组织，不含任何源代码；协议常量是客观事实。实测时间：2026-11-21（源仓库记录）与 2026-11-23（本机实测，见 docs/live-smoke-report.md）。

## 0. 总览

红果内容有两条取数线路、两条取链线路：

| 线路 | 认证 | 用途 |
|---|---|---|
| 官网线（hongguoduanju.com） | 无需签名，普通浏览器请求 | 目录/榜单/题材/翻页、搜索、分集列表、详情/评分、公开直链（单档 360P H.264） |
| App 线（fqnovel.com 域） | 匿名设备注册 + 多头签名 | 多档画质取链、App 目录线、App 搜索、上新补搜 |

协议常量：App 侧 `aid=8662`、`app_name=novelread`、包名 `com.phoenix.read`；各线路伪装不同的客户端版本号（如目录 7.3.5.32、搜索 7.2.2.32、播放 7.4.3.32）与机型档案。

## 1. 官网目录与榜单（对应 catalog.js）

**分类页**：GET `https://hongguoduanju.com/category/{category}[?page=N]`。分类集合：`real-drama`（真人）、`comic-drama`（漫剧）、`ai-drama`（AI）。请求带桌面 Chrome UA、`Referer: https://hongguoduanju.com/`、`Accept-Language: zh-CN`。

页面 HTML 内嵌一段 `_ROUTER_DATA = {…}` 的 JSON（script 标签，2026-11 实测键名为 `category_$`）。解析该 JSON（括号配对提取，不执行脚本）得到：

- `recommendList[]`：条目含 `series_id`、`series_name`、`series_cover`、`series_intro`、`episode_cnt`、`accessible_episode_cnt`、`pay_type`、`tags[]`、`episode_right_text`（如"全71集"/"更新至20集"）、`series_episode_info{episode_cnt, episode_total_cnt, series_status}`（2026-11-28 实测完结剧 `series_status` 也为 1，连载判定以 `episode_right_text` 含「连载/更新至」或 `episode_cnt < episode_total_cnt` 为准）。
- `selectorList[]`：题材行，每项 `items[]{selector_item_id(slug), show_name}`，作为题材筛选项。
- `pagination{total, pageNum, pageSize:24, totalPages}`：翻页依据。

**榜单页**：GET `https://hongguoduanju.com/rank/{board}[?page=N]`。榜单集合：`hot-drama`（热播总榜）、`new-drama`（新剧榜）、`hot-real-drama`（真人热播）、`hot-comic-drama`（漫剧热播）、`hot-ai-drama`（AI热播）、`prestige-drama`（口碑榜）、`hot-search-drama`（热搜榜）。数据在 `loaderData["rank_{board}/page"].content.rankList[]`（20 条/页），条目含 `seriesId`、`title`、`cover`、`rank`、`heatText`（如"9096万热度"）、`scoreText`、`statusTags[]`、`pagination{pageNum,totalPages,nextUrl}`。分类页条目热度在 `hot_score_data.text`（如"6377万热度"）；官网分类页不接受 `sort_type` 参数（实测 `?sort_type=2` 返回 404，固定按热度排序）。

**通用约束**：响应超过 8MB 拒绝；超时 10 秒；同 URL 结果缓存 120 秒（容量 32）；条目 id 须为纯数字且去重；失败时上层降级为空列表提示（本站行为：`/api/catalog` 返回 `failed:true`）。

## 2. 官网搜索（对应 hongguo-search.js）

GET `https://hongguoduanju.com/api/search/result?aid=8662&query={关键词}&page={页}`，头同官网线（JSON Accept）。关键词 NFKC 归一、1–200 字、页码 1–50。

响应 `searchList[]`，条目 `video_data{series_id, series_title, series_intro, episode_cnt, series_status, …}`（早期条目可能把标题放在外层 `name`/`series_title`，需逐字段回退）。输出总数/总页数。错误分类：HTTP 429=频繁、5xx=暂不可用、超时=timeout；空响应或返回 HTML 视为风控（本站如实标注，不重试风暴——重试 ≤1 次、退避 400ms 起）。

## 3. App 目录线（对应 hongguo-app-catalog.js）

为 App 私有接口：host `api5-normal-sinfonlineb.fqnovel.com`（443、https）。分类用 `POST /reading/distribution/category/landpage/v/`（body 含 `filter_ids`、`limit:15`、`offset`、`select_items{genre[],sort:['hot_score'],…}`、`req_type`（首页 default/后续 only_content）、`client_req_type:3`）；榜单用 `GET /reading/bookapi/bookmall/cell/change/v`（query 含 `tab_type`（首页 26/后续 18）、`limit:20`、`cell_id`、`gender:2`、`offset`、`session_id` 等）。

分类常量映射：真人 `(default, short_play)`、漫剧 `(comic_series, comic_series)`、AI `(ai_series, ai_series)`；榜单映射：总榜 `(all, ranklist_hot_play_sc)`、真人 `(human, human_hot_play)`、漫剧 `(comic_series_rank, comic_series_hot_play)`、AI `(ai_playlet, ai_playlet_hot_play)`。

响应：分类取 `payload.data.video_data[]`；榜单取 `payload.data.cell_view.cell_data[].video_data[]`。翻页靠会话游标（每页返回 `has_more`/`next_offset`/`session_id`，按 scope 缓存 ≤32 份、TTL 120 秒、每会话 8 页）。条目过滤 `content_type`：真人 [1]、漫剧/AI [1004]。请求必须带签名头族（见 §7），单请求超时 4 秒，错误折叠为 `APP_*` 码。

## 4. 官网搜索 vs App 搜索 vs 上新补搜

- **App 搜索**（hongguo-app-search.js）：GET `https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/tab/v`，query 在 7.2.2.32 档案上加 `query`、`count:20`、`tab_type:11`、`use_correct:true`、`user_is_login:0`、可选 `search_id/passback`（第 2 页起必带其一）与 `offset`。响应在 `search_tabs` 里取 `tab_type===11` 的 tab，逐单元格取首个带合法 `video_data` 的项（头部/联想无 video_data，跳过）。无总数，游标翻页，预算 8 秒，需签名 + 设备身份。
- **上新补搜**（hongguo-app-new.js）：官网索引滞后时，用分类接口按"上线时间倒序 + 近 7 天（`online_time:['days_7']`）"拉新剧，真人 `(default,short_play)` 与 AI `(ai_series,ai_series)` 两组并行（`Promise.allSettled`，允许部分失败，partial 不缓存）。标题归一匹配（NFKC、去空白标点；相等 0 分 / 包含 1 分 / 反向包含 2 分），带"今日上新"标签者优先，最多 20 条。

**本站调度**（自己的决策，按 design.md §5.4）：并发搜索=官网搜索 + 已启用源的搜索逐源上屏；官网搜索无结果时自动做 App 搜索兜底 + 上新补搜，标记"补搜"来源。

## 5. 分集列表（对应 hongguo.js fetchEpisodeListFromWeb）

并行竞速两个官网页：`/player/{sid}` 与 `/detail?series_id={sid}`（首轮短超时，数百毫秒后对冲重试）。解析 `_ROUTER_DATA`：

- 播放页：`loaderData` 里键名匹配 `player_(series_id)/page` 的项 → `seriesDetail.vid_list[]`（2026-11 实测为 vid 字符串数组，按集序排列），`series_episode_info` 给总集数与状态，`tags[]`、`episode_right_text` 可用。
- 旧结构回退：`vid_list[]` 为对象数组时取 `vid/vid_index`；`accessible_episode_cnt` 只是「官网网页源提供前 N 集」的信息位（上游 8.2 同款 `web_available`，Player 页亦以此文案提示），不决定可播性。

失败回退 App 旧接口 `POST /novel/player/multi_video_detail/preload/v1`（body `{biz_param, dr_scene:'preload', series_id}`，7.1.5.32 固定 query 档案），最多 3 次、线性退避。结果缓存 60 秒。分集条目输出：`vid`、序号、标题（"第 N 集"）、是否锁定（**仅 vid_list 里无 vid 的未更新/缺集**）。`accessible_episode_cnt` 之外的集不标锁定——上游全部集默认可选，网页源未提供的集由取链链路自动尝试 App 片源（2026-11-25 修正：此前误把超过 `accessible_episode_cnt` 的集标锁定，导致 6+ 集在 UI 全灰、取链被短路）。

**2026-11-27 起官网页面只给公开的前几集**（上游项目同日的议题 #217 记录了同一变化；此前页面给的是全量纯数字编号）：

- `/player/{sid}` 与 `/detail?series_id={sid}` 的 `seriesDetail.vid_list` 只剩官网匿名可看的前几集——桌面 UA 5 个，不带 UA 或移动 UA 3 个，`accessible_episode_cnt` 等于其个数；编号换成混淆串 `v1_` 加 base64url 字符（样本 `v1_ip5p0TEniojr9AzEFniQNS7xYUI`）。`episode_cnt`、`series_episode_info.episode_total_cnt` 仍是完整集数。换 Cookie、Referer、语言，或地址里带不带 vid，结果都一样——不是针对单个访客的限流，而是页面本身变了。
- **两套编号各管各的线路**。官网线路只用页面给的编号（混淆串或纯数字）：`/player/{sid}/{编号}`、公开兜底接口的 `item_id` 都认它。App 接口只认纯数字编号。页面给的编号全是纯数字时（旧形状）两套是同一份；出现混淆串时，完整的纯数字编号表向签名库线路要（§12.8「取分集表」）。拿纯数字编号去访问非公开集的官网播放页是 404，所以官网线路不会拿到那种编号。
- **锁定判定**：页面列出的集照旧可点。页面没列出、但不超过「已更新集数」的集：签名库线路启用时不标锁定（点播时再向它要这一集的编号），未启用时标锁定并注明「官网只公开前 N 集，其余集要靠『官方签名库执行』线路（未安装）」。超过已更新集数的集照旧是未更新。**分集列表不等签名库线路**——详情接口还有更新检查、随机推荐、续剧这些不看分集的调用方，列表的响应时间与改动前一样。
- **点播**（§12.10）：先按签名库线路取模型，再按官网线路。页面没给出编号、签名库线路又没取到编号表的集判为不可播，原因写明是线路的问题及其失败原因，不说成「未更新」。
- **预先准备**：详情接口返回后，取源层在后台把这部剧的完整编号表备好（不等待、失败不算数）。签名服务闲置后要冷启动，冷启动时取一次编号表约 4 秒；提前备好后，用户从剧集页点播的首次起播约 2.3 秒（不备好是 8 秒多；2026-11-27 独立部署方式实测）。

## 6. 两条取链线路

### 6.1 官网直链线（fetchPlayUrlFromWeb）

入口页 `https://hongguoduanju.com/player/{sid}/{vid}`（4 秒超时）。校验：loader 数据剧号/集号一致、`publicVideoSeo.available===true` 且 itemId/seriesId 匹配；`protectedPlayback===true` 时该集属"登录后可看"内容，匿名链仅当页面 `application/ld+json` 的 `VideoObject.contentUrl` 存在时可用（2026-11 实测：首集始终给出 `https://hongguoduanju.com/video/public/{vid}/360p.mp4` 匿名试看流；后续集该链存在性按集实测，被拒时如实标注）。`contentUrl` 反转义 `\u002F`、`\u0026`，剥 URL 中 `Range` 参数，公网校验后返回单条明文 MP4（无清晰度选择）。实测该链 **无 Referer 也放行**（206、Range 支持）。

**受保护播放时这条地址只是试看流，本站不拿它当整集**（2026-11-27 实测并修正）：页面标了 `protectedPlayback===true` 时，`contentUrl` 指向的文件只有约 10 秒——《穿越八零，我把娘俩宠成宝》第 1 集是 739KB、时长 10.08 秒，而整集 96.9 秒、6.4MB。这种情况跳过本线路，走 §6.1-兜底；兜底也拿不到时在失败原因里如实写「只有试看流」，不拿试看流凑数。页面没标受保护播放时 `contentUrl` 就是整集，照常采用。页面给的编号可能是混淆串（§5），`/player/{sid}/{编号}` 照常可访问。

### 6.1-兜底 官网公开兜底接口（fallback-play-info；2026-11-24 上游新增，本仓库已按行为迁移）

App 播放模型全链路返回 200/0 字节（风控空响应）时，官网网页播放器仍可经此接口获取**当前公开分集的完整 360p MP4**（不是 SEO 页的 10 秒预览）：

- `POST https://hongguoduanju.com/api/video/protected/fallback-play-info`，body `{"item_id":"<vid>"}`（`item_id` 用官网页面给的编号；2026-11-27 起是 `v1_` 开头的混淆串，接口照常返回整集地址）；头 `User-Agent:WEB_UA`、`Accept/Content-Type: application/json`、`Referer: https://hongguoduanju.com/`；超时 6 秒；响应体上限 64KB。
- 成功条件：HTTP 200 且 `base_resp.StatusCode`（或 `base_resp.code`）=== 0；`main_url` 必须为 https、无 userinfo、主机后缀 `qznovelvod|fqnovelvod|douyinvod.com`；`url_expire`（秒）未过期（留 5 秒余量）。
- 返回映射：360p / h264 / source=web（`spadeA`/`contentKey` 为 null，明文直链）。
- 失败语义：`error: public_fallback_unavailable` → `PUBLIC_ACCESS_LIMITED`（**官网公开片源不提供本集**）→ 本线路失败记录原因，继续 App 签名链（对齐上游 fetchPlayUrlFresh：任何线路失败只进 sources 记录、继续下一条，全部失败才判不可播，此时提示含「需在官方 App 观看」；2026-11-25 修正：此前误按「终止整条回退链」实现，App 线从未被尝试）；其余失败（HTTP_4xx/超时/校验不过）→ 继续后续线路。

### 6.2 App 签名链（fetchAppPlayUrl，多档画质）

唯一的多档画质线路。流程：

1. **匿名设备注册**（playback-device.js）：`POST https://log5-applog-lf.fqnovel.com/service/2/device_register/?tt_data=a&…`。请求体为固定设备档案 JSON（`display_name:红果免费短剧`、`aid:8662`、`update_version_code:73932` 等）gzip 后，与 `sha512(gzip)` 拼接，用 `sha512(sha512(随机32字节)+KDF_SALT)` 派生的 AES-128-CBC key/IV 加密，报文 = hex 前缀 `746305100000` + 随机字节 + 密文。响应取 `device_id`（或 `device_id_str`）与 `install_id`，须为 1–30 位非全零数字。预算 8 秒，失败 10 秒冷却；搜索/目录共享进程内单例身份，播放线每次一次性注册（防关联）。
2. **多路由请求**（2026-11-24 上游 8.2 状态，按序尝试，任一路由成功即返回；空响应=风控，继续下一路由；总预算 12 秒）：
   - **preload（首选，8.x 起）**：`POST https://reading.snssdk.com/novel/player/multi_video_model/preload/v1?{query}`。query：`aid:8662`、`app_name:novelread`、`version_code/update_version_code/manifest_version_code:74532`、`version_name:7.4.5.32`、`channel:update_64`、`device_type:25053RT47C`、`device_brand:Redmi`、`os_version:16`、`os_api:36`、`ac:wifi`、`language:zh`、`host_abi:arm64-v8a`、`iid/cdid/device_id`。body gzip：`biz_param{device_level:2, disable_digg_stat:false, disable_video_relate_book:false, need_all_video_definition:true, need_mp4_align:false, use_os_player:false, use_server_dns:false, video_platform:1024}`、`mixed_video_id_map{'1004':[vid]}`、`dr_scene:'preload'`。头：`User-Agent: okhttp/4.12.0`、`Accept: application/json`、`Content-Type: application/json; charset=utf-8`、`Content-Encoding: gzip` + 播放器家族签名（含 `x-ss-stub`）。
   - **video_tab**：`GET https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/?{query}`。query 同 74332 族 + `video_id`、`video_id_type:0`、`device_level:1`、`need_all_video_definition:1`、`need_mp4_align:0`、`use_os_player:0`、`video_platform:1024`、`source:0`、`from_video_id:`（空）。**GET 无 body → 播放器家族签名不含 `x-ss-stub`**；`User-Agent` 为 version_code `73932` 形态、`Accept: application/json`。该端点属播放器签名家族：通用 Argus/Ladon 签名会被空 body 拒绝（7.7 恢复的正确姿势）。
   - **player/v1（B/A 双域名）**：`POST https://api5-normal-sinfonline{b,a}.fqnovel.com/novel/player/multi_video_model/player/v1?{query}`，body gzip：`biz_param{device_level:3, need_all_video_definition:true, …}`、`mixed_video_id_map{'1004':[vid]}`、`dr_scene:'player'`；query 含 `vid`、`ts`、`_rticket`（74332 族）。
   - 全局节奏：播放/预取/下载共享一个节奏队列（相邻请求 ≥1 秒，含设备注册）；403/429 触发熔断。设备身份进程内复用（8.x「会话复用」语义），失败 10 秒冷却。
3. **响应映射（全部路由通用封套）**：`code===0` 且 `data['1004'][vid].video_model`（JSON 字符串）→ `video_list{}`，每档位字段 `main_url`、`backup_url[]`、`codec_type`、`quality_desc|vheight`、`vwidth/vheight`、`encrypt_info.encrypt`、`encrypt_info.spade_a`、`key_seed`。`code!==0` 该路由记失败并继续下一路由。
4. **加密处理**：`key_seed` 存在时逐 URL 走 spade 解密（密钥派生：双层 sha512 KDF 取前 32 字节为 AES-128-CBC key/IV，报文头校验 `0xa8 0x01 0x00`）；`spade_a` 派生内容密钥（自定义 base64 归一、前 3 字节异或推长、种子 85/246 交替变换，还原 16 字节 AES key，即 CENC 解密 key）。下载侧用内容密钥做 CENC AES-CTR 解密；浏览器不解密（本站不给浏览器加密流）。
5. **编码取舍**：H.264（h264/avc/avc1）rank 0 最优先；HEVC（hevc/h265/hvc1/hev1/bytevc1，bytevc1 对外标 hevc）rank 1；bytevc2 rank 2 无浏览器方案（仅当宽高/时长可确认才列出，用于"该集无法在浏览器播放"提示）。auto=同分辨率全部兼容编码并列；固定画质=按档过滤，不允许静默降档；仅剩 bytevc2 时报"无可兼容源"。

### 6.3 画质档位

档位以字符串/短边像素为准：`4k→2160`、`2k→1440`、`fhd→1080`、`hd→720`、`sd→480`、`ld→360`。官网线仅单档 360P H.264；App 线常为 360P/540P/720P/1080P 多档，加密（CENC）档浏览器不可播。

### 6.4 批量取链（downloadLinks）

下载是「一次请求内顺序解析所有选中集」。分集不再标锁定后，全选可能一次带上几百集；若连续 **3 集**因线路级故障失败（官网不公开本集且 App 线也没取到——同一批次内线路状态不会变），其余集不再请求上游，直接标记失败「前 3 集取链均因片源线路不可用失败，本集未再请求上游，可稍后重试」。成功一集即重新计数。目的：避免一次全选对官网与 App 接口各打出上百次必然失败的请求。

### 6.5 取源边界（2026-11-25 对照上游 8.3 实测）

- 上游 8.3 默认取源顺序为四条线路：`openhongguo`（Apache-2.0 的社区 npm 包，Go 编译成 WASM）→ 原生 SDK 助手（`hongguo-sdk-playback`，仅 macOS/Windows 的可执行程序，用 Unicorn 模拟执行官方 App 的签名库来生成真签名）→ `app`（纯 JS 重写的签名算法，约 900 行，GPL）→ `web`（官网公开片源）。
- 本仓库只按行为迁移了 `web` 两条。原生助手与 GPL 签名算法不迁移（许可与平台限制，后者依赖桌面端二进制）。
- 本机网络实测：`openhongguo` 设备注册与分集列表正常，但取播放模型对公开的第 1 集与非公开的第 6 集同样返回 `ANONYMOUS_LIMITED`（匿名空结果，允许换设备重试后仍空）。即播放模型接口对匿名客户端的空响应是环境级的，不是本仓库签名实现单方面的问题；上游自身的 `app` 线路也带有「空响应→换设备身份重试、相邻请求间隔 1 秒、熔断」的整套应对。
- 因此在当前环境下，超过官网公开前缀的集，本仓库三条线路都取不到，按 §6.1-兜底 的提示如实说明；选集不再置灰（§5），线路可用的环境里会自动恢复可播。
- 本仓库 App 线已知偏差（已定位、未修——修了也不改变上面结论）：设备注册的密钥派生多算了一次 sha512（实现为 `kdfKey(sha512(rand))`，规格与上游为 `sha512(sha512(rand)+SALT)`，服务端因此解不开报文、返回 `device_id:0`）；注册报文的设备档案字段少于上游、`_gen_time` 位置与单位不符；缺 `Accept`、`x-neptune` 请求头。

## 7. 签名头族（App 线请求头）

| 头 | 算法要点 |
|---|---|
| `x-khronos` | 秒级时间戳 |
| `x-ss-req-ticket` | 毫秒时间戳字符串（**7.7 起播放器家族不再发送**） |
| `x-ss-stub` | body MD5（大写 hex；仅带 body 请求；**GET 无 body 时不发送**） |
| `x-ladon` / `x-helios` | 以 MD5(随机 4 字节 + aid) 34 轮表加密字符串 `{ts}-{licenseId}-{aid}`，输出「随机字节+密文」base64；不同线路 licenseId 不同（旧播放线 1611921764、V5 线 646637794、通用线 1588093228） |
| `x-gorgon` | 对 query/body 的 MD5 前 4 字节 + SDK 版本 + 时间戳做 RC4 变体与逐字节混淆，hex 输出（含前缀字节与 16 位随机数） |
| `x-argus` | protobuf 消息（license、device_id、query 版本名、stub/query 的 SM3 前 6 字节等）经 Simon 分组密码 + AES-CBC，前缀 `f281`，base64 |
| `x-medusa` | protobuf 消息（固定 magic、SDK 版本、query 的 SM3 前 6 字节、query+body 的 SM3、设备档案）经 SM3 派生密钥 xmxor + 自定义 AES-CBC（key/IV 为固定 32 字节 hex），base64 |

签名分支依赖 `getIv` 混合链（吸收 SM3(query)、MD5(body)、时间戳小端字节），不同线路要求不同分支值；生成时按毫秒递增 `_rticket` 重试（通用线 ≤128 次、V5 线 ≤1024 次）直到命中。SM3 为国密 GB/T 32905 哈希（Node 内置 crypto 无此算法，需自带实现）。

> 本站实现取舍（如实声明）：官网直链线与公开兜底线全部实现；App 线按 §6.2 多路由（preload → video_tab → player）尽力实现，签名头族中 medusa 为语义构造值（不可字节级重构成员，见 decisions #31），受上游间歇风控影响，实测结论以 docs/live-smoke-report.md 为准。取链顺序为官网直链 → 公开兜底 → App 线（与上游 app 优先相反：本站实测官网直链零风控且稳定，详见 decisions #40）。

## 8. 详情与公开数据（public-details.js）

GET `https://hongguoduanju.com/detail?series_id={sid}`（或播放页），无 Cookie、禁重定向、8MB 上限、30 秒缓存。解析：

- `seriesDetail`：剧号/集号、`episode_label`、完结状态、`published_at`（秒/毫秒自判，须为过去时间）、`series_intro`、封面。
- `seriesSocialInfo`：`rating`、`rating_count`、`series_like_count`、`series_favorite_count`。
- 本站取用四项：评分、评分人数、点赞数、首次公开日期（详情页上另有热度文案，取自 `seriesSocialInfo.hot_score_data`）。页面数据里先是不含业务字段的布局条目，按 `seriesSocialInfo` 认出业务条目，没有时退到带 `seriesDetail` 的条目。
- 评论不取用：页面数据里另有 `seriesSocialInfo.reviews`（整剧剧评）与 `episodeSocialInfo.reviews[]`（本集评论），但评论与弹幕功能已于 2026-11-27 按用户决定删除（decisions #50），取源层不再解析这两个字段，也没有本集评论接口。

## 9. 媒体地址公网校验（web-media-guard.js）

仅允许 http/https、无 userinfo；字面 IP 必须公网；主机名须含点、不得以 `localhost/local/internal/lan/home` 结尾。拒绝网段：

- IPv4：`0/8`、`10/8`、`100.64/10`、`127/8`、`169.254/16`、`172.16/12`、`192.168/16`、`192.0.0/24`、`192.0.2/24`、`198.18/15`、`198.51.100/24`、`203.0.113/24`、`224/4` 及以上。
- IPv6：仅允许 `2000::/3` 全局单播（且排除 `2001:db8::/32`、`2001::/32`、`2002::/16`）；`::1`、`fe80::/10`、`fc00::/7`、`ff00::/8` 拒绝。

Socket 实际解析结果逐一校验（防 rebinding）；解析全为 Fake-IP（198.18/15，VPN 环境）且 https 时走 DoH 竞速（`1.1.1.1/dns-query` 与 `223.5.5.5/resolve`，4 秒超时，按最小 TTL 缓存 ≤60 秒）；每次重定向目标再校验。代理连接与直连连接 socket 池隔离（直连媒体请求绝不复用代理 socket）。

## 10. 其他内置来源（备用线路）

| 来源 | host | 能力 | 要点 |
|---|---|---|---|
| 西饭 xifan | xifan-api-cn.youlishipin.com | 目录/搜索/详情/取链 | `ret===0` 封套，数据按 `elements` 分块（详见 §10.1）；HTTPS 明文 mp4；`unlock!==true` 视为锁定；剧集 ID `{内容方}:{duanjuId}` |
| 河马 hema | www.kuaikaw.cn | 目录/搜索/详情/取链 | `__NEXT_DATA__` 解析（详见 §10.2）；搜索 POST `/seo/video/6007`；仅免费集可取链，优先 `mp4720p` |
| DramaBox | www.dramabox.com | 目录/搜索/详情/取链 | 仅接受官方 CDN dramaboxdb.com 未加密 https mp4；403/451=地区受限 |
| ReelShort | www.reelshort.com | 目录/搜索/详情/取链 | `__NEXT_DATA__`；锁定字段 `locked/is_locked/isCharge`；支持 mp4/hls |

自定义源（苹果 CMS）：标准 `provide/vod/?ac=list|detail` JSON 接口，超管增删改/测试/启停（design.md §5.11）。

### 10.1 西饭（2026-11-24 本机实测）

公共查询参数 `version=2001001&androidVersionCode=28`。封套 `{ret, timestamp, result}`，`ret≠0` 为失败（如 1400 参数无效、1405 关键词为空）。返回内容按 `result.elements[]` 分块，每块以 `dataType` 标明类型、`contents[]` 是块内条目。

- **分类目录**：`GET /xifan/drama/portalPage?reqType=duanjuCategory`。`dataType=duanjuCategory` 的块里，每条 `categoryItemVo{categoryId, oppoCategory(名称), version}`；`type=duanjuCategory` 的是快捷分类（都市、青春、现代言情、豪门、大女主、逆袭、打脸虐渣、穿越），`type=duanjuCategoryMapping` 的是分组（推荐/情节/角色/主题/集数），分组下另有二级分类。
- **分类列表**：`GET /xifan/drama/portalPage?reqType=aggregationPage&offset={N}&categoryId={id}&categoryNames={名称}&categoryVersion={version}`，分类三项取自目录项；不带分类条件时没有内容。`dataType=aggregationPage` 的块每页 30 条（`offset` 每页加 30），`result.offset` 是下一页起点。同一个 `offset` 先后两次请求，条目和顺序可能不同（上游按推荐位轮换），`result.hasMore` 恒为 true。
- **条目 `duanjuVo`**：`id`、`duanjuId`、`title`、`coverImageUrl`、`desc`、`total`（总集数）、`updateStatus`（`over`=完结、`updating`=连载）、`source`（内容方代号，如 huabo、jiuzhou、cp360）、`categories[]`、`status`（`up`=上架）、`playViewText`（热度文案）、`actorList[]`。列表条目另带 `currentEpisode`（第 1 集）。
- **搜索**：`GET /xifan/search/getSearchList?keyword={关键词}&pageIndex={页}`。`dataType=dramaSearchList` 的块每页 10 条，条目同上（`title` 内含 `<tag>` 高亮标记，需去掉）；没有更多时 `result.hasMore=false`。
- **详情**：`GET /xifan/drama/getDuanjuInfo?source={内容方}&duanjuId={剧集号}`（`source` 传数字会返回 1400）。`result` 是完整的 `duanjuVo` 加 `episodeList[]`：`episodeId`、`index`（集序号）、`title`、`unlock`、`bizType`（`normal`=正片、`missEpisode`=缺集）、`playUrl`、`videoWidth/Height`、`videoDuration`。
- **取链**：`episodeList[n].playUrl` 形如 `https://dj.youlishipin.com/duanju/video302?source=…&duanjuId=…&episodeId=…&fakeDuid=`，访问时 302 到带签名的明文 https mp4（H.264，签名约 1 小时有效）。`unlock≠true` 或没有 `playUrl` 的集不可播。

本站行为：剧集 ID = `{内容方}:{duanjuId}`；找剧「题材」即 8 个快捷分类，默认都市（上游没有「全部」）；同一分类页的结果缓存 120 秒，避免翻页来回时列表跳变；`status=down` 的条目不展示。

### 10.2 河马（2026-11-24 本机实测）

页面内嵌 `__NEXT_DATA__`（JSON），数据在 `props.pageProps`；请求带 `pname: www.kuaikaw.cn` 与来源页地址。

- **列表**：`GET /browse`（全部，第 1 页）、`/browse/{分类id}`、`/browse/{分类id}/{页码}`；多个分类 id 用 `-` 连接，`0` 表示全部。`pageProps{typeThreeId, typeName, bookList[], page, pages, typeThreeList[]}`，`bookList` 每页 10 条，`pages` 是总页数。
- **分类**：`typeThreeList[]{name, typeThreeIds[]}`，共 126 项，首项是「全部」。
- **条目**：`bookId`、`bookName`、`coverWap`、`introduction`、`bookTypeThree[{id,name}]`、`totalChapterNum`、`followCount`（热度文案）、`actor`、`actress`、`status`、`statusDesc`（如「完本」）。
- **详情**：`GET /drama/{bookId}`。`pageProps{bookInfoVo, chapterList[], bookInfoVoList[]}`；`chapterList[]{chapterId, chapterIndex, chapterName, isCharge, chapterVideoVo}`，`isCharge` 为 `"0"` 是免费集，付费集没有 `chapterVideoVo`；`chapterVideoVo` 含 `mp4`、`m3u8`、`mp4720p`、`m3u8720p`。
- **搜索**：`POST /seo/video/6007`，JSON `{sourceType:1, keyword, index:1}`（`index` 从 1 起，传 0 报参数非法）。返回 `{retCode, data:{isMore, totalSize, bookList[], keywordHot[], typeThreeList[]}}`，`retCode===0` 为成功。
- **取链**：免费集取 `chapterVideoVo.mp4720p`，没有则 `mp4`；明文 https mp4，不带来源页地址也能访问。

本站行为：剧集 ID = `bookId`；`statusDesc` 含「连载」或「更新」记为连载，其余记为完结；找剧「题材」即 126 个分类，默认「全部」。

### 10.3 详情与取链按来源选适配器

详情、下一季、取链、下载这几个接口按请求里的 `?source=` 选适配器，不带时用首个来源。前端只在剧集不属于首个来源时，才在详情页、播放页地址和接口请求上带 `?source=`（首个来源的地址保持不变）。观看记录和收藏按各自保存的 `source` 选适配器（上新日历、检查更新）。

## 11. 创作者专辑（content_type 1003；2026-11-24 上游 8.2 新增，本仓库登记缓行）

目录/详情返回 `content_type: 1003` 的剧为「创作者专辑」，普通分集链路不适用：

- 分集列表与播放统一走 `POST /novel/player/album_detail/v1/`（播放器家族 V5 签名，POST gzip）：body `{album_id, series_ids: [], need_video_detail_info: true, biz_param: {video_platform: 3}}`；大整数字段（album_id/series_id 及 _str）须按字符串保留。
- 解析：视频行仅收 `content_type: 1001` 的 vid；专辑自身 `content_type: 1003`；封面等 URL 过滤 `.heic`。
- 空响应（EMPTY_RESPONSE）重试 ≤3 次。
- **本仓库缓行依据**：design.md 本期功能清单不含创作者专辑内容类型；固定数据模式亦无此类剧目。已在取源层规格登记，二期实现时按本节行为重写。

## 12. 可选外部签名服务接入规范（JSONL 子进程协议）

红果官网匿名只公开每部剧的前几集。主应用（MIT）**不内置、不分发**任何第三方二进制或逆向签名实现，而是通过环境变量 `MINGDRAMA_SDK_SIGNER` 预留了一条可选的外部子进程扩展接口（`src/lib/source/hongguo/sdk-client.ts`）。未配置或入口不存在时，本线路自动停用，主应用照常运行官网公开线路。

> 注：具体的外部签名服务实现已剥离至独立私有仓库维护（decisions #73），本公开文档仅保留主应用侧的通用进程协议与接入约束。

### 12.1 外部服务进程协议（stdin / stdout JSONL）

- **启动参数**：`node <entry> --cache <目录> --idle-ms <闲置退出毫秒数>`。缓存目录由主应用提供真实绝对路径（`<MINGDRAMA_DATA_DIR>/sdk-signer`）。
- **输入（stdin，每行一个 JSON）**：
  - `{"id":N,"video":"<vid>"}` 或 `{"id":N,"videos":["<vid>"…]}`（1–8 个，去重保序，vid 为纯数字字符串）；可选 `contentType`（默认 `"1004"`）。
  - `{"id":N,"series":"<剧号>"}`（纯数字字符串，查询完整分集编号表）。
  - `{"cmd":"ping"}` / `{"cmd":"quit"}`。
- **输出（stdout，每行一个 JSON）**：
  - 成功：`{"id":N,"ok":true,"models":{"<vid>":{…}},"contentKeys":{"<vid>":["<32 位十六进制>"…]},"userAgent":"…"}` 或 `{"id":N,"ok":true,"vids":["<vid>"…]}`（下标 `i` 对应第 `i+1` 集）。
  - 失败：`{"id":N,"ok":false,"stage":"<阶段>","error":"<原因>"}`。
  - 控制命令回 `{"ok":true}`；诊断日志写 `stderr`。

### 12.2 本站接入策略

- **位置与启用**：通过 `MINGDRAMA_SDK_SIGNER` 指定入口文件（设为 `off` 强制停用）；未设置时按默认路径顺序探测 `<cwd>/sdk-signer/dist/service.mjs`（如 Docker 只读挂载 `/app/sdk-signer`）与 `<cwd>/../../sdk-signer/dist/service.mjs`。入口文件不存在时自动停用。
- **缓存目录**：`<数据目录>/sdk-signer/`。
- **取链顺序**：外部签名服务线路（启用时）→ 官网直链 → 官网公开兜底 → §6.2 旧 App 线路。
- **模型 → 档位**：`model.video_list[]` 每项取 `video_meta.definition / codec_type / vwidth / vheight / size`、`encrypt_info.encrypt / spade_a / encryption_method`、`main_url`、`backup_url`。编码：`h264/avc/avc1` → h264；`hevc/h265/hvc1/hev1/bytevc1` → hevc；`bytevc2` → bytevc2；其他丢弃。地址必须是 HTTPS、无用户信息、主机在 `qznovelvod.com`、`fqnovelvod.com`、`douyinvod.com` 之下。加密档仅在加密方式为 `cenc` 开头（或未声明）且密钥为 32 位十六进制时附带密钥下发给浏览器解密；`backupUrl` 留作主地址慢时的并发兜底地址。
- **健壮性策略**：单请求串行；模型缓存 2 分钟（最多 128 条）；分集表缓存 10 分钟（最多 64 部），详情接口返回后在后台预先备表；连续 3 次失败熔断 60 秒；单次超时 45 秒（冷启动首请求放宽到 120 秒）；闲置 5 分钟退出并按需重建；终止子进程时先发 `SIGTERM`，2 秒未退再 `SIGKILL`。
- **批量下载**：按每批最多 8 集请求；取不到的集逐集回落官网线路。

## 13. 加密流的浏览器端解密（2026-11-26 登记）

签名库线路取回的流全部是加密的（2026-11-25 实测：HEVC、CENC、360p–1080p 五档，没有明文档）。硬约束「服务器零视频流量」不变：**浏览器直接从视频 CDN 取流、在本地解密**，服务器只多传一个 16 字节的密钥。本节实现为 `src/lib/media/cenc.ts`，只依赖浏览器与 Node 都有的标准接口（WebCrypto、fetch、Blob），所以同一份代码既能跑在浏览器里，也能在 Node 测试里跑。

上游没有可参考的浏览器实现（2026-11-26 核对）：它的桌面版与 Docker 版在主进程或服务端解密，自写解密器只认「不分片 + senc + 整样本」，遇到其他形态会静默产出仍是密文的文件；它给本项目的交接文档把解密链列为「不迁」。只有安卓版是在网页脚本里解析、解密后生成 Blob 地址交给播放器——本节走的就是这条路。

### 13.1 内容密钥

- 每条加密流的 `encrypt_info` 里有 `spade_a`（base64）、`kid` 与 `encryption_method`（实测恒为 `cenc-aes-ctr`）。内容密钥（16 字节）由 `spade_a` 推导：base64 解码（`-`→`+`、`_`→`/`）；有效区间长度 = 总长 −（前三个字节的异或值）+ 47，再封顶为总长 − 1，不足 33 即无效；从第 2 个字节起逐字节还原——两个滚动值（初值 85、246）按下标奇偶交替，把「上一滚动值 异或 当前字节」减去 21 与下标的置位数后写回，并把当前字节存成该滚动值；还原结果的第 2 至 33 字节应是 32 位十六进制，即密钥。
- 推导在独立目录 `sdk-signer/src/contentkey.ts` 里做（它来自上游 GPL 代码所描述的行为），随服务进程的响应以 `contentKeys`（与 `video_list` 顺序对应）交给主应用；主应用取链时把它放进档位的 `key` 字段（decisions #47）。
- **密钥校验**（与上游一致）：只有「加密方式是 `cenc` 开头（或没写）且密钥是 32 位十六进制」的加密档才带密钥，规范成小写；其余加密档不带密钥，按不可播处理。加密方式没写时先按可解处理，因为解密模块会按文件里声明的方案再核一次（见 13.3 第 6 条）。

### 13.2 实测的文件形态（《穿越八零，我把娘俩宠成宝》两集 × 五档一致）

- 索引在前的普通 MP4（`ftyp`、`moov`、`free`、`mdat`），不分片。
- **两条轨，一把密钥**：视频轨 `encv`（`frma` = `hvc1`），音频轨 `enca`（`frma` = `mp4a`）；两个 `tenc` 里的密钥编号相同。每轨 `sinf` = `frma` + `schm`（`cenc`，版本 0x00010000）+ `schi`（`tenc`）。
- `tenc` 版本 0，**保留字段占 2 个字节**（规范写 1 个，不少封装器写 2 个）：其后依次是「是否受保护」1 字节、**每样本 IV 长度 8**、密钥编号 16 字节。
- `senc` 版本 0、标志 0：只有每样本的 8 字节 IV，**没有子样本信息**（整样本加密）；相邻样本的 IV 逐个加 1。
- `saiz`（每条辅助信息 8 字节）与 `saio`（只给 1 个偏移，指向 `senc` 里的第一个 IV）。**`saiz` 的两个固定字段顺序与规范相反**：规范是「条数 4 字节、默认长度 1 字节」，这里是「默认长度在前、条数在后」（视频轨 1665 个样本写的是 `08 00 00 06 81`）。
- 一集里各清晰度的样本数相同（如第 6 集：视频 1665 个、音频 2870 个）。单集 360p 约 2MB、1080p 约 3.5–6MB。CDN 对任意 UA 都放行，`Access-Control-Allow-Origin: *`，支持 Range；**带 Referer 会 403**（页面需 `Referrer-Policy: no-referrer`，本站已全局设置）。
- 耗时（2026-11-26 实测）：取流 0.1–0.4 秒；Node 里解密 2–6MB 的文件 55–90 毫秒。

### 13.3 解密模块必须处理的形态

正式实现不只按 13.2 的形态写，还要兼容其他常见排布：

1. **取流**：`fetch(url, { referrerPolicy: "no-referrer", credentials: "omit" })`；非 2xx 或空正文报错；按 `Content-Length` 报告进度。**大小上限 256MB**（`MAX_MEDIA_BYTES`：解密要把整个文件放进内存；上游在线播放的上限是 300MiB）——声明的长度超限时一个字节都不读，没声明长度时读到超限为止。
   **主地址慢就换备用地址**（`HEDGE_AFTER_MS` = 1.2 秒）：每条流带一个合规的备用地址 `backupUrl`（另一组 CDN 主机）。先用主地址；1.2 秒内没下完就同时向备用地址要，谁先下完用谁，另一路立即中止；主地址直接失败（如 403）时立刻改要备用地址，不等。进度取两路里走得最远的那条，不倒退；两边都失败时报主地址的失败原因。实测依据（2026-11-26）：同一个 4MB 的文件在 `v9-reading-video` 主机上要 11–12 秒，在备用主机上 0.2–0.5 秒；主地址快时 0.5 秒内就下完，不会去碰备用地址。
2. **解析**（ISO 基础媒体文件格式）：
   - 顶层盒（box）支持 32 位与 64 位长度；在 `moov` 里逐 `trak` 读 `tkhd`（轨道号）、`mdia/hdlr`（类型）、`mdia/minf/stbl`。
   - **文件里有几条受保护的轨就解几条**，都用同一把密钥（视频与音频混在一个文件里时两条都要解）；本身是明文的轨不动。
   - `stsd` 的样本描述条目：`encv`/`enca` 表示受保护；条目内的 `sinf`：`frma`（原始格式四字符码）、`schm`（加密方案）、`schi/tenc`（默认 IV 长度、常量 IV、默认是否受保护）。`tenc` 版本 0 的保留字段按「总长减 18 字节」推算（1 或 2 个字节）。
   - **非分片**样本表：`stsz`/`stz2`（每样本大小）、`stco`/`co64`（分块偏移）、`stsc`（块到样本的映射），推出每个样本的绝对偏移与大小。
   - **分片**（`moof`/`mdat` 交替）：`traf` 里 `tfhd`、`tfdt`、`trun`，逐片推出样本偏移；轨道靠 `tfhd` 的轨道号对应 `moov/trak/tkhd`。基准数据偏移的几种写法都要认：
     - `tfhd` 给了基准偏移：按 `tfhd` 的版本读 4 或 8 字节；**写成 0 表示写出时位置还没定、事后也没回填，这时按本片 `moof` 的起点算**；
     - 标了 `default-base-is-moof`：基准是本片 `moof` 的起点；
     - 都没给（旧写法）：本片第一条轨以 `moof` 起点为基准，后面的轨接着前一条轨的数据末尾；**每个分片重新算**。
     - 同一条轨在同一条 `traf` 里可以拆成多段 `trun`：后一段没给数据偏移就接着前一段的末尾。
   - **每样本 IV 与子样本**：优先 `senc`（标志含 0x2 时带子样本表：每条「明文字节数、受保护字节数」，明文字节数默认 2 字节、版本 1 且标志含 0x4 时 4 字节）；`senc` 的条数可以多于该片样本数，取前几条。没有 `senc` 时用 `saiz`（每条辅助信息长度）+ `saio`（辅助信息的偏移）：
     - `saiz` 的「条数在前」「默认长度在前」两种字段顺序都认——两种读法都与盒长度对得上时，取条数较少的那种（另一种是把默认长度当成了条数的高位，大得离谱）；
     - `saio` 每条辅助信息给一个偏移；或只给第一个偏移，其余各条按 `saiz` 的长度连续排列。分片里这些偏移与样本数据用同一个基准；旧写法没给基准时是文件内的绝对偏移。
     - IV 长度取 `tenc` 的默认值；为 0 时用 `tenc` 的常量 IV（版本 1）。
3. **解密**（方案 `cenc` = AES-CTR）：
   - 计数器块 = IV 左对齐、右侧补零到 16 字节；按 64 位计数递增（WebCrypto `AES-CTR`、`length: 64`）。安全上下文优先用原生 WebCrypto；非安全上下文（如移动端通过局域网 HTTP 访问）下浏览器不提供 `crypto.subtle`，自动降级到纯 JS AES-CTR（`src/lib/media/aes-ctr.ts`，支持 128/192/256 位密钥，仅低 64 位计数器大端递增回绕，行为与 WebCrypto 完全一致）。
   - 每个样本从自己的 IV 重新开始；**同一样本内各子样本的受保护部分连续使用同一段密钥流**（明文部分不消耗计数），所以把一个样本的全部受保护字节拼成一段，一次解密后再写回原位；没有子样本表就是整样本加密。
   - 每解密一批样本让出一次事件循环（页面不卡顿），并按字节报告进度。让出用的是一个用完即关的消息通道：没关的通道在 Node 里会一直拽住事件循环，解密完进程退不出去（2026-11-27 冒烟时发现并修正；浏览器里不受影响，服务器也不解密，受影响的只有脚本）。
4. **改写标记**（保持文件长度与所有偏移不变）：样本描述条目类型恢复成 `frma` 里的原始格式（`hvc1`/`hev1`/`avc1`/`mp4a`…）；`sinf`、`senc`、`saiz`、`saio`、`pssh` 盒原地改成同大小的 `free` 盒。
5. **数据区保护**：受保护样本的位置必须落在 `mdat` 里。落到文件头或别的盒里，说明上面的定位推错了（或文件本身不自洽），报 `CENC_MALFORMED`，一个字节都不动——否则会把文件头解坏。
6. **明确不支持**（报 `CENC_UNSUPPORTED`，调用方按「该档不可播」处理）：
   - 加密方案不是 `cenc`（`cbcs`/`cbc1`/`cens`——WebCrypto 没有不带填充的 AES-CBC 与原始 ECB）；
   - `tenc` 给出了分块图样（只加密一部分块），有没有子样本表都不支持；
   - 找不到每样本 IV；IV 长度既非 8 也非 16。
   - 文件里没有任何受保护轨时不需要解密，原样返回。
7. **其他错误**：结构残缺（截断、缺 `moov`、条数对不上、样本越界）报 `CENC_MALFORMED`；密钥长度不是 16/24/32 字节报 `CENC_BAD_KEY`；取流失败（非 2xx、空正文、网络异常、超过大小上限）报 `CENC_FETCH`；调用方自己取消时原样抛出取消错误。

### 13.4 测试印证

- `tests/unit/cenc.test.ts`：夹具由 `tests/unit/cenc-fixture.ts` **按规范独立搭出**、用 node:crypto 加密（被测模块用 WebCrypto，两套实现互为印证），覆盖 13.3 的每一种形态；解密结果必须与同一构造器生成的「明文对照文件」逐字节一致。
- `tests/unit/cenc-ffmpeg.test.ts`：ffmpeg 独立生成的加密样本（`tests/unit/cenc-ffmpeg-fixture.ts`，内容是 ffmpeg 自带的测试图案与正弦波）。它的写法与线上文件、合成夹具都不同（数据区排在 `moov` 前面、视频子样本加密、`saiz` 是规范的字段顺序）；解密后每条轨的样本必须与明文文件逐字节相同，本机有 ffmpeg 时再完整解码、逐帧比对。
  - ffmpeg 9.0.2 的两条已知缺陷记录在夹具文件头部：多条轨共用分片头时，写出的音频加密信息不自洽（它自己都解不出来）；不加 `default_base_moof` 时把基准偏移写成 0（它自己也解不出来，本模块按 13.3 的规则能解）。
- 真实数据：第 6 集、第 317 集各取 360p 与 1080p，解密后 ffmpeg 完整解码 0 错误（2026-11-26）。

### 13.5 接入

- 取链接口对「加密且带密钥」的档位照常返回地址与 `key`（`isPlayableVariant`：不是 ByteVC2，且要么明文、要么带密钥）。
- 播放页选中带密钥的档位时：取流 → 解密 → 生成 `video/mp4` 的 Blob 地址交给 `<video>`；离开页面或换源时释放。明文档直接用原地址。
- 下载同理：带密钥的档位先取流解密，再用 Blob 触发保存；明文档直接下载。
- HEVC 的解码由浏览器原生支持或软解兜底承担（见 §14）。

## 14. HEVC 的解码：原生优先，解不了就软解（2026-11-26 登记）

签名库线路取回的流全是 HEVC（§13）。浏览器原生解不了 HEVC 时，用 `@libmedia/avplayer`（1.3.1，LGPL-3.0-or-later）在页面里解码。本节实现为 `src/lib/media/hevc.ts`（判定）、`src/lib/media/soft-player.ts`（把库包成控制面）、`src/lib/media/media-controls.ts`（播放页与解码方式之间的接口），播放页只跟「控制面」打交道。

### 14.1 什么时候走软解

- **判定**（`pickDecoder`）：H.264 各家浏览器都能原生解；HEVC 在原生解不了的浏览器上走软解；还没取到链时按原生算。
- **原生 HEVC 的探测**（`canPlayHevc`）：用 `canPlayType` 逐个问 `hvc1.1.6.L93.B0`、`hev1.1.6.L93.B0`、`hvc1.1.60.L186.0`、`hev1.1.60.L186.0`、`hvc1`、`hev1`（前四个是本站流的实际编码串），任一不是空串就算能。只写 `hvc1` 的话 Chrome 会答「不行」，所以必须带档次与级别、而且几种写法都要问到。探测只在首次渲染做一次；服务端渲染时碰不到 `document`，先按「能」算（它只影响开播之后的渲染，不影响首屏）。
- **兜底切换**：浏览器声称能解、`<video>` 实际却报错时，那一条地址改走软解，只切一次；换了地址自动作废。
- **实测支持情况（2026-11-26）**：macOS 上的系统 Chrome 原生支持；项目自带的测试浏览器（Playwright 的 Chromium）不支持。
- ByteVC2 没有任何浏览器方案（§6.3），取链接口已把它挡在外面，不会走到这里。

### 14.2 库怎么接进来

- **库不进应用的包**。它运行时按「自己所在的文件位置」取分片、并据此创建 Worker；被打包工具打进去之后那个位置是个占位符，Worker 起不来（实测：`open stream failed, ret: -2097152`）。做法：
  - `pnpm dev` / `pnpm build` 先执行 `scripts/stage-soft-player.mjs`，把依赖包里的 `dist/esm/`（33 个文件，约 1.4MB）原样拷到 `public/software/avplayer/lib/`（不入库，见 `.gitignore`）；
  - 播放页用到时才加载稳定入口：`import(/* webpackIgnore: true */ "/software/avplayer/lib/entry.js")`——注释让打包工具原样保留这条导入（Next 文档「Lazy Loading → Magic Comments」）；地址必须从站点根目录起算（播放页在多级路径下面，相对地址会落错地方）。入口由摆放脚本生成（见下面「缓存」），它转发库的全部导出，并带上两个内容指纹。
- **缓存**（2026-11-27 登记；用户要求「尽量少下载，只有更新后才重新下载」）：
  - 摆放脚本给库文件、解码器文件各算一个**内容指纹**（`scripts/soft-player-revision.mjs`：逐文件「相对路径 + 内容的 SHA-256」汇总成 16 位十六进制）。内容不变指纹不变；库升级不会让解码器重新下载，反过来也一样。
  - 页面访问的都是带指纹的地址：库是 `/software/avplayer/v/<库指纹>/lib/…`（库按自己所在的地址取分片，分片也就自动带了指纹），解码器是 `<wasmBaseUrl>/v/<解码器指纹>/decode/…`。`next.config.ts` 用一条重写规则把 `/software/avplayer/v/:rev([0-9a-f]{16})/:path*` 指回 `/software/avplayer/:path*`，并给这类地址加 `Cache-Control: public, max-age=31536000, immutable`。
  - 稳定入口 `lib/entry.js` 不带指纹，按 Next 对 `public/` 文件的默认值 `max-age=0` 每次向服务器确认有没有变（没变回 304）。指纹不合法（不是 16 位十六进制）时封装层退回不带指纹的基址。
  - 重写规则接受任何合法形状的指纹：部署新版本后，还开着旧页面的浏览器按旧指纹取文件照样取得到，不会 404。
  - `/software/` 在登录拦截的放行名单里（`src/proxy.ts`）。否则没登录态时浏览器拿到的是一个带永久缓存头的重定向，会把「跳去登录页」一直记住。
  - 实测（2026-11-27，独立部署方式，没有原生 HEVC 的浏览器播第 317 集）：第一次 6 个请求共 920KB（入口 0.9KB、库主文件 159KB、4 个解码器 782KB）；紧接着第二次播放只传 0.3KB（入口 304，其余全部取自浏览器缓存），起播由 6.3 秒降到 2.1 秒。
- **wasm 解码器自托管**在 `public/software/avplayer/`，不用库默认的公共 CDN（目标用户在国内，公共 CDN 不稳定，而且会让用户的请求发往第三方）：
  - 文件名后缀由库探测浏览器能力后决定：WebAssembly 支持 SIMD → `-simd`；否则支持线程 → `-atomic`；否则无后缀。本站带 SIMD 版与无后缀的基础版各 4 个（`decode/hevc`、`decode/aac`、`resample/resample`、`stretchpitch/stretchpitch`，共 3.9MB），**不带 `-atomic`**（多线程版要配跨域隔离响应头，决策 #21）。不支持 SIMD、却支持线程的极端组合会取不到文件，按软解失败处理。
  - 播一集 HEVC + AAC 的 MP4 实际只会请求 4 个：`decode/hevc`、`decode/aac`、`resample/resample`、`stretchpitch/stretchpitch`（各一个变体）。
  - 来源、版本、大小与 SHA-256 记在 `scripts/soft-decoder-assets.json`；`scripts/fetch-soft-decoder-assets.mjs` 重新下载并逐个核对（先落临时目录，全对上才覆盖）。解码器版本必须与 `package.json` 里的 `@libmedia/avplayer` 一致。同目录放 `NOTICE.txt` 与 `COPYING.LGPLv3`（LGPL 要求随二进制分发许可与来源）。
- **传给库的东西必须是完整地址或内存里的字节**：库在 Worker 里取文件，Worker 解析不了相对地址。
  - 源直接给文件对象：`load(new File([blob], "episode.mp4", { type: "video/mp4" }), { ext: "mp4", isLive: false })`。不走网络地址——HTTP 源要求服务器支持按字节区间读取（Range），否则跳转之后解码器会读到错位的数据。
  - `wasmBaseUrl` 传 `${location.origin}/software/avplayer`；封装层拿到入口里的解码器指纹后，实际传给库的是它下面带指纹的地址（见上面「缓存」）。
- **选项**：`enableWorker: true`（单线程 Worker）、`enableHardware: false`、`enableWebCodecs: false`、`enableWebGPU: false`、`checkUseMSE: () => false`（不让库退回 MSE）。

### 14.3 封装层的行为（实测得到的约束）

- **画面与声音**：库写进一个 `MediaStream`，交给原来的 `<video>`（`srcObject`）。此时 `<video>` 不设 `src`，也不听它自己的事件（时间、结束都由库报告）；流里还没有轨道时 `play()` 的 Promise 不会返回，所以不等它。
- **时间单位**：库是毫秒（整数），封装层对外一律是秒。
- **操作排队**：对库的操作排成一条队，后一个等前一个做完。实测：跳转还没完成就起播，播放会从头开始、起播的 Promise 也不返回；先等跳转完成再起播则一切正常。「回到上次看到的位置」正是这样连着发生的两步。
- **暂停后用 `play()` 恢复**（库的 `resume()` 不是这个用途）。
- **事件翻译**：`time`（毫秒 → 秒）、`playing`/`played` → 播放、`paused` → 暂停、`ended` → 播完、`error` → 出错（取消息）。库的 `loaded` 事件在 `load()` 内部就发完了，外面接不住，所以 `load()` 返回后补报一次「就绪」，并把控制面一起交给调用方。
- **声音不经过 `<video>`**（库直接送到声卡）：静音与音量要经控制面的 `volume` 设置。
- **收尾**：不再听库的事件、清掉 `srcObject`、让库释放解码线程。换源、离开页面、重试时都会收掉上一套。
- **性能（2026-11-26，Apple Silicon 上的无头 Chromium，纯软件渲染）**：360P 与 1080P（1080×1924）都能实时播放，2 倍速、跳转正常；1080P 播放 5 秒渲染 604 帧、零丢帧；文件已在内存时起播约 0.4 秒。性能弱的设备上 1080P 软解可能吃力，用户可以切到低清晰度。

### 14.4 页面表现

- 等待提示：「正在加载解码器…这台设备的浏览器不能直接播放这种编码，正在准备软解」。
- 软解起不来（库或解码器取不到）或解码出错：画面里给出「本集解码失败」与原因，按钮「重试播放」。
- 清晰度面板的说明：软解中显示「本机浏览器不能直接解这种编码,已用软解播放」。

### 14.5 测试印证

- `tests/unit/hevc.test.ts`：探测与判定。
- `tests/unit/soft-player.test.ts`：用假的库注入，钉住封装层传了什么、事件怎么翻译、单位怎么换、操作怎么排队、怎么收尾；入口里带合法指纹时解码器走带指纹的地址，指纹不合法时退回不带指纹的基址。
- `tests/unit/soft-player-revision.test.ts`：内容指纹只跟内容有关——与修改时间、遍历顺序无关，任一文件变化或增删都会变，跳过的文件不算内容；稳定入口的内容。
- `tests/e2e/security.spec.ts`：未登录也能取到软解库与解码器，带指纹的地址带永久缓存头、入口不带，指纹形状不对的地址 404。
- 真实浏览器（2026-11-26）：项目自带的 Chromium（无原生 HEVC）在站内播放页走软解——从上次位置续播、点进度条跳转、2 倍速都正常，只请求了自托管的 4 个解码器；系统 Chrome 走原生，不请求任何解码器。
- 真实浏览器（2026-11-27，缓存）：同一个浏览器连播两次，第二次只传 0.3KB（见 §14.2「缓存」）。
