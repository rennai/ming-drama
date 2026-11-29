/**
 * 与第三方源仓库的重复代码检测：
 *  - 归一化：去注释、去空白、去字符串字面量分隔符影响；
 *  - 判据（两条均不得违反）：
 *    1) 归一化后连续 ≥8 行相同的片段（跨文件对）；
 *    2) 单文件对中相同行（按行内容）累计占本仓库该文件行数 ≥10%。
 *  - 协议常量/URL 等事实性行（<40 字符的行）豁免——行为重写允许复述公开协议事实。
 *
 * 运行：node scripts/check-dup.mjs <本仓库根> <源仓库根>
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const [oursRoot = ".", theirsRoot = "/Users/pangbin/workspace/opensource/hongguo-drama"] =
  process.argv.slice(2);

function walk(dir, exts, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = path.join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (["node_modules", ".git", ".next", "reference"].some((d) => name === d)) continue;
      walk(full, exts, out);
    } else if (exts.some((e) => name.endsWith(e))) {
      out.push(full);
    }
  }
  return out;
}

/** 归一化：去注释/空白；短行（协议常量事实）忽略 */
function normalizeLines(src) {
  const noComments = src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/(^|\s)\/\/.*$/gm, "$1")
    .replace(/(^|\s)#.*$/gm, "$1");
  return noComments
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(
      (l) =>
        l.length >= 12 && // 短行（常量名/URL 片段/括号）不计
        !/^(return|throw|continue|break)\b/.test(l) || l.length >= 24, // 平凡控制流语句不计
    );
}

const ourExts = [".ts", ".tsx", ".mjs", ".css"];
// 含 .py：上游的原生取源助手（官方签名库执行线路的参考实现）是 Python，sdk-signer 是按它的行为重写的，也要比
const theirExts = [".js", ".cjs", ".mjs", ".jsx", ".css", ".html", ".py"];

const ourFiles = walk(path.resolve(oursRoot, "src"), ourExts)
  .concat(walk(path.resolve(oursRoot, "scripts"), ourExts))
  .concat([path.join(oursRoot, "src", "app", "globals.css")].filter((f) => existsSync(f)));
const theirFiles = walk(theirsRoot, theirExts);

function existsSync(f) {
  try {
    statSync(f);
    return true;
  } catch {
    return false;
  }
}

console.log(`本仓库代码文件: ${ourFiles.length}；源仓库代码文件: ${theirFiles.length}`);

// 预计算源仓库：8 行窗口哈希 → 位置
const WINDOW = 8;
const theirWindows = new Map(); // hash -> [file, line]
const theirLineSets = theirFiles.map((f) => {
  const lines = normalizeLines(readFileSync(f, "utf8"));
  for (let i = 0; i + WINDOW <= lines.length; i++) {
    const h = lines.slice(i, i + WINDOW).join("\n");
    if (!theirWindows.has(h)) theirWindows.set(h, []);
    theirWindows.get(h).push([f, i]);
  }
  return { file: f, set: new Set(lines) };
});

let violations8 = 0;
let violations10 = 0;

for (const f of ourFiles) {
  const lines = normalizeLines(readFileSync(f, "utf8"));
  // 判据 1：8 行窗口
  for (let i = 0; i + WINDOW <= lines.length; i++) {
    const h = lines.slice(i, i + WINDOW).join("\n");
    if (theirWindows.has(h)) {
      const [tf, ti] = theirWindows.get(h)[0];
      console.log(
        `[≥8 行相同] ${path.relative(oursRoot, f)}:${i + 1} ↔ ${path.relative(theirsRoot, tf)}:${ti + 1}`,
      );
      violations8++;
    }
  }
  // 判据 2：相同行占比 ≥10%
  const count = new Map();
  for (const l of lines) {
    if (count.has(l)) count.set(l, count.get(l) + 1);
    else count.set(l, 1);
  }
  for (const { file: tf, set } of theirLineSets) {
    let same = 0;
    for (const [l, c] of count) if (set.has(l)) same += c;
    if (lines.length >= 20 && same / lines.length >= 0.1) {
      console.log(
        `[行占比 ${(same / lines.length * 100).toFixed(1)}%≥10%] ${path.relative(oursRoot, f)} ↔ ${path.relative(theirsRoot, tf)}`,
      );
      violations10++;
    }
  }
}

console.log(`\n结果: ≥8 行相同片段 ${violations8} 处；≥10% 行占比文件对 ${violations10} 对`);
if (violations8 > 0 || violations10 > 0) process.exit(2);
console.log("重复代码检测通过 ✓");
