#!/usr/bin/env node
/**
 * 校验仓库内自托管的软解 WASM 文件与 scripts/soft-decoder-assets.json 清单完全一致（字节长度 + SHA-256），
 * 同时核对 package.json 锁定的 @libmedia/avplayer 版本与清单版本一致。
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(new URL("..", import.meta.url).pathname);
const manifest = JSON.parse(readFileSync(path.join(root, "scripts", "soft-decoder-assets.json"), "utf8"));
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

const declaredVersion = pkg.dependencies?.["@libmedia/avplayer"];
if (declaredVersion !== manifest.version) {
  console.error(
    `[verify-soft-decoder] package.json 中的 @libmedia/avplayer (${declaredVersion}) 与清单版本 (${manifest.version}) 不一致`,
  );
  process.exit(1);
}

let failed = 0;
for (const entry of manifest.files) {
  const fullPath = path.join(root, manifest.target, entry.path);
  if (!existsSync(fullPath)) {
    console.error(`[verify-soft-decoder] 缺少文件: ${manifest.target}/${entry.path}`);
    failed++;
    continue;
  }
  const data = readFileSync(fullPath);
  const sha256 = createHash("sha256").update(data).digest("hex");
  if (data.length !== entry.bytes || sha256 !== entry.sha256) {
    console.error(
      `[verify-soft-decoder] 校验不通过: ${entry.path}（期望 ${entry.bytes}B / ${entry.sha256}，实际 ${data.length}B / ${sha256}）`,
    );
    failed++;
  }
}

if (failed > 0) {
  process.exit(1);
}

console.log(
  `[verify-soft-decoder] 已校验 ${manifest.files.length} 个 WASM 解码器（@libmedia/avplayer ${manifest.version}），大小与 SHA-256 全部一致。`,
);
