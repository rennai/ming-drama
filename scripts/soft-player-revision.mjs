// 软解资源的「内容指纹」：给一组文件逐个算哈希，再汇总成一个短指纹。
// 内容不变，指纹就不变；任何一个文件变了，指纹就变。与文件的修改时间、遍历顺序无关。
// 摆放脚本（stage-soft-player.mjs）用它生成带指纹的地址：浏览器可以对这类地址一直缓存，
// 只有内容更新、指纹变了之后才会重新下载。
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/** 系统杂物，不算内容 */
const IGNORED = new Set([".DS_Store", "Thumbs.db"]);

/** 目录下的全部文件：相对该目录的路径（统一用 / 分隔），按路径排序 */
export function listFiles(dir, prefix = "") {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (IGNORED.has(name)) continue;
    const full = path.join(dir, name);
    const relative = prefix ? `${prefix}/${name}` : name;
    if (statSync(full).isDirectory()) out.push(...listFiles(full, relative));
    else out.push(relative);
  }
  return out;
}

/**
 * 若干目录合在一起的内容指纹（16 位十六进制）。
 * 每个文件按「组名 + 相对路径 + 内容的 SHA-256」喂进总哈希；组名用来区分不同目录下的同名文件。
 * @param {Array<{ name: string; dir: string; skip?: (relativePath: string) => boolean }>} groups
 */
export function fingerprintTree(groups) {
  const total = createHash("sha256");
  for (const group of groups) {
    for (const relative of listFiles(group.dir)) {
      if (group.skip?.(relative)) continue;
      total.update(`${group.name}/${relative}\n`);
      total.update(createHash("sha256").update(readFileSync(path.join(group.dir, relative))).digest());
    }
  }
  return total.digest("hex").slice(0, 16);
}

/**
 * 稳定入口 entry.js 的内容：转发库的全部导出，并带上两个指纹。
 * 库的真实文件由 next.config.ts 的重写规则从 /software/avplayer/v/<指纹>/… 指回 /software/avplayer/…。
 * @param {string} libRevision 库文件的内容指纹
 * @param {string} wasmRevision 解码器文件的内容指纹
 */
export function renderSoftEntry(libRevision, wasmRevision) {
  return [
    "// 由 scripts/stage-soft-player.mjs 生成，不要手改。",
    "// 这是一个稳定的入口：每次用到之前，浏览器会向服务器确认它有没有变（体积很小）。",
    "// 它指向的真实文件地址里带内容指纹——内容不变地址就不变，浏览器可以一直缓存，只有更新后才重新下载。",
    `export { default } from "../v/${libRevision}/lib/avplayer.js";`,
    `export * from "../v/${libRevision}/lib/avplayer.js";`,
    `export const libRevision = "${libRevision}";`,
    `export const wasmRevision = "${wasmRevision}";`,
    "",
  ].join("\n");
}
