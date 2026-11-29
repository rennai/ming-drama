#!/usr/bin/env node
/**
 * 从 CHANGELOG.md 抽取指定版本章节内容输出到 stdout，供 GitHub Release 使用。
 * 用法：node scripts/extract-changelog.mjs v0.1.0
 * 找到返回退出码 0；未找到或为空返回退出码 2（调用方可据此回退自动生成说明）。
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const rawArg = process.argv[2]?.trim();
if (!rawArg) {
  console.error("用法: node scripts/extract-changelog.mjs <version>");
  process.exit(1);
}

const version = rawArg.replace(/^v/, "");
const root = path.resolve(new URL("..", import.meta.url).pathname);
const file = path.join(root, "CHANGELOG.md");
if (!existsSync(file)) {
  process.exit(2);
}

const lines = readFileSync(file, "utf8").split(/\r?\n/);
const headerPattern = new RegExp(`^##\\s+\\[v?${version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\](?:\\s|$)`);

let start = -1;
for (let i = 0; i < lines.length; i++) {
  if (headerPattern.test(lines[i])) {
    start = i + 1;
    break;
  }
}

if (start === -1) {
  process.exit(2);
}

let end = lines.length;
for (let i = start; i < lines.length; i++) {
  if (/^##\s+\[/.test(lines[i])) {
    end = i;
    break;
  }
}

const body = lines.slice(start, end).join("\n").trim();
if (!body) {
  process.exit(2);
}

process.stdout.write(`${body}\n`);
