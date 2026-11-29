# MingDrama 品牌标识与使用规范

> 一页式轻量指南，供站长与开发者维护站点、PWA 图标及周边物料时查阅。

## 1. 标识立意与版本
- **核心立意**：将 **MingDrama** 两个首字母 **M** 与 **D** 共享脊柱融为单一几何印章，在 **D** 的半圆穹顶内腔镂空出精准 60° 负空间播放光窗——紧凑稳固、无需多余装饰即可同时传达品牌名与「直连起播」属性。
- **纯矢量无字体依赖**：所有主符号与 `MingDrama` 组合字标均为手工构造的闭合几何路径（零 `<text>`、零滤镜、零栅格）。
- **版本矩阵**（位于 `docs/brand/logo/`）：
  - **符号（`symbol/`）**：`ming-drama-symbol-amber.svg`（深底琥珀）、`ming-drama-symbol-ink.svg`（浅底暖墨）、`ming-drama-symbol-white-opt.svg`（深底反白光学微瘦版，补偿光渗效应）、`ming-drama-symbol-small.svg`（16–32 px 小尺寸特调版）、`ming-drama-app-icon.svg`（圆角容器主屏图标）、`ming-drama-app-icon-maskable.svg`（Android 安全区自适应图标）、`ming-drama-tile-dark.svg`（深色容器徽标）及纯黑/纯白/单色 PNG。
  - **横版锁排（`horizontal/`）**：`ming-drama-horizontal-dark.svg`（深色主题主用）、`ming-drama-horizontal-color.svg`（浅色主题主用）及纯黑/纯白/单色变体与 1200 px 透明 PNG。
  - **竖版锁排（`stacked/`）**：`ming-drama-stacked-dark.svg`、`ming-drama-stacked-color.svg` 及 1000 px PNG。
  - **纯字标（`wordmark/`）**：`ming-drama-wordmark-dark.svg`、`ming-drama-wordmark-light.svg` 及单色变体。
  - **Web / PWA 全套（`web-icons/`）**：`favicon.ico`（16/32/48）、`favicon.svg`、`apple-touch-icon.png`（180）、`icon-192/512.png`、`maskable-512.png` 等。
  - **展示预览板**：[presentation.html](presentation.html)。

## 2. 安全净空（Clear Space）
- 围绕标志四周保留至少 **`1 × U`** 的空白净空，其中 **`U`** 等于 **MD 符号内左侧竖干宽度**（在 `256×256` 画布上为 `32` 单位，即符号高度的 `1/5`）。净空随标志等比缩放，不使用固定像素值。

## 3. 最小使用尺寸
| 版本 | 屏幕最小尺寸 | 印刷最小宽度 | 说明 |
|---|---|---|---|
| 横版锁排 | 宽 `96 px`（高约 `28 px`） | `25 mm` | 窄屏顶栏或更小场景改用纯符号 |
| 竖版锁排 | 宽 `72 px` | `20 mm` | 适合登录卡片、海报与 README 封面 |
| 独立符号 | `16 px` | `6 mm` | `≤ 32 px` 优先选用 `ming-drama-symbol-small.svg` 或容器版 `favicon.svg` |

## 4. 色彩体系（与全站 CSS 令牌同源）
| 名称 | 令牌（`amber` 主题） | HEX | RGB | CMYK（参考） | 用途 |
|---|---|---|---|---|---|
| 暖琥珀放映光 | `--accent` | `#F0A93C` | `240, 169, 60` | `0, 30, 75, 6` | 品牌主高亮、深底符号（`--brand-mark`）、App 图标底色 |
| 炭黑幕布 | `--bg-canvas`（dark） | `#0A0A0D` | `10, 10, 13` | `75, 68, 62, 90` | 深色模式主背景、深色徽标容器 |
| 暖深墨 | `--accent-contrast` / `--brand-mark`（light） | `#1A120A` | `26, 18, 10` | `55, 65, 80, 82` | 琥珀底与浅底上的主符号前景色（与琥珀对比度 `8.7:1`） |
| 暖米白 | `--text-primary`（dark） | `#EEECE6` | `238, 236, 230` | `5, 4, 8, 0` | 深色模式下 `Ming` 字色与反白字色 |
| 暖纸白 | `--bg-canvas`（light） | `#F5F4F0` | `245, 244, 240` | `3, 2, 5, 0` | 浅色模式主背景 |
| 炭褐字色 | `--text-primary`（light） | `#232220` | `35, 34, 32` | `65, 60, 62, 72` | 浅色模式下 `Ming` 字色 |
| 深琥珀（浅底强调字） | `--accent-text`（light） | `#B86E0A` / `#C88218` | `184, 110, 10` | `12, 46, 95, 8` | 浅白底上 `Drama` 字标与强调字高对比度色 |

**推荐底色搭配**：
- 深炭黑底（`#0A0A0D` / `#141419`）→ 暖琥珀符号 `#F0A93C` + 暖米白 `Ming` + 暖琥珀 `Drama`（对比度 `10.3:1`）
- 暖纸白 / 纯白底 → 暖深墨符号 `#1A120A` + 炭褐 `Ming` + 深琥珀 `Drama`
- App / 主屏图标容器 → 暖琥珀底 `#F0A93C` + 暖深墨符号 `#1A120A`（内部播放窗透出暖琥珀）
- 复杂剧照/海报上 → 使用纯白反白版或琥珀/炭黑圆角容器版，切勿直接压在杂乱亮部画面上

## 5. 界面字体系
- 界面正文字体沿用站点系统无衬线栈：`-apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif`（零外部字体包下载负担，兼顾中英文混排清晰度）。
- 品牌主标中的 `MingDrama` 轮廓为专属几何矢量路径，MIT 许可归属本项目，无第三方字体授权限制。

## 6. 禁止事项（Don'ts）
- 请勿非等比拉伸、压扁或旋转符号。
- 请勿在纯白浅底上直接用低对比度的浅琥珀画细小文字或符号。
- 请勿添加外发光、硬投影、描边或多彩渐变来破坏单色剪影。
- 请勿拆分 M 与 D、改变两者间距，或用普通系统字体重新拼凑横/竖版官方矢量锁排。

## 7. 项目维护与图标重建
- 站点运行时使用的 PWA / Apple / Favicon 图标位于 `public/`（由 `docs/brand/logo/symbol/` 矢量母版派生）。
- 修改母版后运行 `node scripts/generate-icons.mjs` 即可重新生成 `public/icons/ming-drama-icon-{192,512}[-maskable].png`、`public/apple-touch-icon.png` 与 `public/favicon.ico`。
