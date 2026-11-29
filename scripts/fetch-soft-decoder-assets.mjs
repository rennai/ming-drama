#!/usr/bin/env node
// 重新下载软解库的 wasm 解码器，并按清单核对大小与 SHA-256。
// 只在需要更新解码器版本时运行：node scripts/fetch-soft-decoder-assets.mjs
// 下载先落在临时目录，核对通过才覆盖 public/software/avplayer 里的目标文件；任何一个不过就什么都不写。
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(new URL("..", import.meta.url).pathname);
const manifest = JSON.parse(readFileSync(path.join(root, "scripts/soft-decoder-assets.json"), "utf8"));
const staging = path.join(tmpdir(), `mingdrama-soft-decoders-${process.pid}`);
mkdirSync(staging, { recursive: true });

try {
  const verified = [];
  for (const file of manifest.files) {
    const response = await fetch(`${manifest.source}/${file.path}`);
    if (!response.ok) throw new Error(`${file.path}：下载失败（HTTP ${response.status}）`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (bytes.byteLength !== file.bytes || digest !== file.sha256) {
      throw new Error(`${file.path}：与清单不符（大小 ${bytes.byteLength}/${file.bytes}，SHA-256 ${digest.slice(0, 12)}…/${file.sha256.slice(0, 12)}…）`);
    }
    const staged = path.join(staging, file.path);
    mkdirSync(path.dirname(staged), { recursive: true });
    writeFileSync(staged, bytes);
    verified.push(file.path);
  }
  for (const file of manifest.files) {
    const target = path.join(root, manifest.target, file.path);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(path.join(staging, file.path)));
  }
  console.log(`已核对并写入 ${verified.length} 个解码器文件到 ${manifest.target}（${manifest.project} ${manifest.version}）`);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
