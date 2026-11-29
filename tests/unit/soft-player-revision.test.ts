import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fingerprintTree, listFiles, renderSoftEntry } from "../../scripts/soft-player-revision.mjs";

/**
 * 软解资源的内容指纹（scripts/soft-player-revision.mjs）：摆放脚本用它生成带指纹的地址，
 * 浏览器据此一直缓存、只在内容更新后重新下载。所以指纹必须只跟内容有关，
 * 跟文件的修改时间、目录遍历顺序、系统杂物都没关系。
 */

const dirs: string[] = [];
/** 建一个临时目录；值为 null 表示建子目录 */
const make = (files: Record<string, string | null>): string => {
  const dir = mkdtempSync(join(tmpdir(), "mingdrama-soft-rev-"));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    if (content === null) mkdirSync(join(dir, name));
    else writeFileSync(join(dir, name), content);
  }
  return dir;
};
const write = (dir: string, name: string, content: string): void => writeFileSync(join(dir, name), content);
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("软解资源的内容指纹", () => {
  it("列出目录下的全部文件（含子目录），按路径排序，跳过系统杂物", () => {
    const dir = make({ "b.js": "b", "a.js": "a", ".DS_Store": "junk", "sub/x.js": "x", "sub/deep/y.js": "y" });
    expect(listFiles(dir)).toEqual(["a.js", "b.js", "sub/deep/y.js", "sub/x.js"]);
  });

  it("是 16 位十六进制；内容相同则指纹相同，与文件的修改时间无关", () => {
    const first = make({ "a.js": "a", "sub/b.js": "b" });
    const second = make({ "sub/b.js": "b", "a.js": "a" });
    const of = (dir: string) => fingerprintTree([{ name: "lib", dir }]);
    expect(of(first)).toMatch(/^[0-9a-f]{16}$/);
    expect(of(second)).toBe(of(first));

    const stamp = new Date("2020-01-01T00:00:00Z");
    utimesSync(join(first, "a.js"), stamp, stamp);
    expect(of(first)).toBe(of(second));
  });

  it("任何一个文件的内容变了、或增删文件，指纹就变", () => {
    const dir = make({ "a.js": "a", "sub/b.js": "b" });
    const of = () => fingerprintTree([{ name: "lib", dir }]);
    const before = of();
    write(dir, "sub/b.js", "changed");
    expect(of()).not.toBe(before);
    write(dir, "sub/b.js", "b");
    expect(of()).toBe(before);
    write(dir, "c.js", "c");
    expect(of()).not.toBe(before);
  });

  it("不同目录下的同名文件互不影响；跳过的文件不算内容", () => {
    const first = make({ "a.js": "same" });
    const second = make({ "a.js": "same" });
    expect(fingerprintTree([{ name: "lib", dir: first }])).toBe(fingerprintTree([{ name: "lib", dir: second }]));
    expect(fingerprintTree([{ name: "wasm", dir: first }])).not.toBe(fingerprintTree([{ name: "lib", dir: first }]));

    write(second, "entry.js", "generated");
    expect(fingerprintTree([{ name: "lib", dir: second, skip: (file) => file === "entry.js" }])).toBe(
      fingerprintTree([{ name: "lib", dir: first }]),
    );
    // 两组目录合在一起算：解码器那组变了，总指纹也变
    const wasm = make({ "h265.wasm": "v1" });
    const both = () => fingerprintTree([{ name: "lib", dir: first }, { name: "wasm", dir: wasm }]);
    const before = both();
    write(wasm, "h265.wasm", "v2");
    expect(both()).not.toBe(before);
  });

  it("稳定入口：转发库的默认导出与其余导出，并带上两个指纹", () => {
    const entry = renderSoftEntry("0123456789abcdef", "fedcba9876543210");
    expect(entry).toContain('export { default } from "../v/0123456789abcdef/lib/avplayer.js";');
    expect(entry).toContain('export * from "../v/0123456789abcdef/lib/avplayer.js";');
    expect(entry).toContain('export const wasmRevision = "fedcba9876543210";');
    expect(entry).toContain('export const libRevision = "0123456789abcdef";');
  });
});
