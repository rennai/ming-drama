import { describe, expect, it } from "vitest";
import { sm3Hex, opensslRef } from "@/lib/source/hongguo/sm3";
import { renderFileName } from "@/lib/filename";

describe("SM3 国密哈希（GB/T 32905，公开标准实现）", () => {
  const cases = ["abc", "abcd".repeat(16), "MingDrama 短剧测试 123", "x".repeat(200), ""];

  it("与系统 openssl SM3 一致（可用时）", () => {
    for (const s of cases) {
      const ref = opensslRef(s);
      if (ref === null) continue; // openssl 无 sm3 时跳过（开发机有）
      expect(sm3Hex(s), JSON.stringify(s.slice(0, 16))).toBe(ref);
    }
  });

  it("输出恒为 64 位十六进制（32 字节）", () => {
    for (const s of cases) {
      expect(sm3Hex(s)).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("标准测试向量 abc", () => {
    // GB/T 32905-2016 附录 A 示例（与 openssl 参考一致）
    expect(sm3Hex("abc")).toBe(
      "66c7f0f462eeedd9d1f2d46bdc10e4e24167c4875cf2f7a2297da02b8f4ba8e0",
    );
  });
});

describe("下载文件名模板（design.md §5.9）", () => {
  it("替换 {剧名}{集}{标题} 变量", () => {
    const name = renderFileName("{剧名}/第{集}集-{标题}", {
      剧名: "重生七零",
      集: "62",
      标题: "第 62 集",
    });
    expect(name).toBe("重生七零／第62集-第 62 集");
  });

  it("清洗浏览器 download 属性非法字符", () => {
    const name = renderFileName("{剧名}", { 剧名: 'a/b\\c:d*e?f"g<h>i|j', 集: "1", 标题: "" });
    expect(name).not.toMatch(/[/\\:*?"<>|]/);
  });
});
