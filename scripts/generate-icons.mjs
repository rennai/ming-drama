/**
 * 应用图标生成（构建脚本，产物提交进版本库）：
 * 从品牌矢量母版 docs/brand/logo/symbol/ 派生：
 *   - public/icons/ming-drama-icon-{192,512}.png（圆角琥珀底 + 暖深墨 MD 符号）
 *   - public/icons/ming-drama-icon-{192,512}-maskable.png（满铺琥珀底 + 安全区 MD 符号）
 *   - public/icons/ming-drama-favicon.svg（现代浏览器矢量标签页图标）
 *   - public/apple-touch-icon.png（180×180 满铺无透明角，适配 iOS 自动裁圆角）
 *   - public/favicon.ico（内含 16/32/48 三档 PNG 帧）
 *
 * 运行：node scripts/generate-icons.mjs
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(".");
const BRAND = path.join(ROOT, "docs", "brand", "logo", "symbol");
const OUT = path.join(ROOT, "public");

const APP_ICON_SVG = path.join(BRAND, "ming-drama-app-icon.svg");
const MASKABLE_SVG = path.join(BRAND, "ming-drama-app-icon-maskable.svg");

/** 使用 rsvg-convert 将 SVG 渲染为指定正方形尺寸的 PNG Buffer */
function renderSvgToPng(svgContent, size) {
  return execFileSync("rsvg-convert", ["-w", String(size), "-h", String(size), "-f", "png"], {
    input: svgContent,
    maxBuffer: 20 * 1024 * 1024,
  });
}

/** 将多张正方形 PNG 封装为标准多帧 Windows/浏览器 ICO（Vista+ PNG-in-ICO） */
function buildIco(frames) {
  const count = frames.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = icon
  header.writeUInt16LE(count, 4);

  const dir = Buffer.alloc(16 * count);
  let offset = 6 + 16 * count;
  frames.forEach(({ size, png }, idx) => {
    const pos = idx * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, pos);
    dir.writeUInt8(size >= 256 ? 0 : size, pos + 1);
    dir.writeUInt8(0, pos + 2);
    dir.writeUInt8(0, pos + 3);
    dir.writeUInt16LE(1, pos + 4); // planes
    dir.writeUInt16LE(32, pos + 6); // bpp
    dir.writeUInt32LE(png.length, pos + 8);
    dir.writeUInt32LE(offset, pos + 12);
    offset += png.length;
  });

  return Buffer.concat([header, dir, ...frames.map((f) => f.png)]);
}

const appIconSvg = readFileSync(APP_ICON_SVG, "utf8");
const maskableSvg = readFileSync(MASKABLE_SVG, "utf8");
// iOS apple-touch-icon 必须满铺底色（去掉 rx 圆角属性，交给系统裁切，避免四角露黑）
const appleTouchSvg = appIconSvg.replace('rx="56"', 'rx="0"');

mkdirSync(path.join(OUT, "icons"), { recursive: true });

for (const size of [192, 512]) {
  writeFileSync(
    path.join(OUT, "icons", `ming-drama-icon-${size}.png`),
    renderSvgToPng(appIconSvg, size),
  );
  writeFileSync(
    path.join(OUT, "icons", `ming-drama-icon-${size}-maskable.png`),
    renderSvgToPng(maskableSvg, size),
  );
}

writeFileSync(path.join(OUT, "apple-touch-icon.png"), renderSvgToPng(appleTouchSvg, 180));
copyFileSync(APP_ICON_SVG, path.join(OUT, "icons", "ming-drama-favicon.svg"));

const icoFrames = [16, 32, 48].map((size) => ({
  size,
  png: renderSvgToPng(appIconSvg, size),
}));
writeFileSync(path.join(OUT, "favicon.ico"), buildIco(icoFrames));

console.log("MingDrama icons generated to public/ from docs/brand/logo/symbol/");
