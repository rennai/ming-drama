#!/usr/bin/env node
// 把软解库 @libmedia/avplayer 的 ESM 构建原样拷到 public/software/avplayer/lib/，供播放页在运行时按地址加载。
//
// 为什么不直接 import("@libmedia/avplayer")：这个库运行时会按「自己所在的文件位置」去取它的分片、并据此创建 Worker。
// 被打包工具打进去之后那个位置是个占位符，Worker 起不来（2026-11-26 实测：open stream failed, ret: -2097152）。
// 所以它不进应用的包，而是当作静态资源原样摆放（wasm 解码器在同目录的 decode/ 等处，见 NOTICE.txt）。
//
// 缓存：另生成一个稳定的入口 lib/entry.js，它指向带内容指纹的地址 /software/avplayer/v/<指纹>/…
// （next.config.ts 把这类地址指回真实文件，并加上永久缓存头）。内容不变，指纹不变，浏览器只在首次或更新后下载。
// 库文件与解码器文件各算各的指纹：库升级不会让 3.9MB 的解码器重新下载。
//
// 由 `pnpm dev` / `pnpm build` 自动执行；目标目录不入库（见 .gitignore）。
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fingerprintTree, renderSoftEntry } from "./soft-player-revision.mjs";

const root = path.resolve(new URL("..", import.meta.url).pathname);
// 按包的 exports（import 条件）解析：得到 dist/esm/avplayer.js
let entry;
try {
  entry = fileURLToPath(import.meta.resolve("@libmedia/avplayer"));
} catch {
  console.error("[stage-soft-player] 找不到 @libmedia/avplayer：先 pnpm install");
  process.exit(1);
}
const source = path.dirname(entry);
if (!entry.endsWith(`${path.sep}esm${path.sep}avplayer.js`) || !existsSync(entry)) {
  console.error(`[stage-soft-player] @libmedia/avplayer 的入口不是 dist/esm/avplayer.js（${entry}）`);
  process.exit(1);
}
const version = JSON.parse(readFileSync(path.join(source, "..", "..", "package.json"), "utf8")).version;
const assets = path.join(root, "public", "software", "avplayer");
const target = path.join(assets, "lib");

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(source, target, { recursive: true });
writeFileSync(path.join(target, "VERSION"), `${version}\n`);

// 入口与版本说明本身不算库的内容（入口里要写指纹，不能反过来把入口算进去）
const libRevision = fingerprintTree([
  { name: "lib", dir: target, skip: (file) => file === "entry.js" || file === "VERSION" },
]);
const wasmRevision = fingerprintTree(
  ["decode", "resample", "stretchpitch"].map((name) => ({ name, dir: path.join(assets, name) })),
);
writeFileSync(path.join(target, "entry.js"), renderSoftEntry(libRevision, wasmRevision));
console.log(
  `[stage-soft-player] 已摆放 @libmedia/avplayer ${version} → public/software/avplayer/lib（库指纹 ${libRevision}，解码器指纹 ${wasmRevision}）`,
);
