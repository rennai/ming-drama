import { describe, expect, it } from "vitest";
import { renderFileName } from "@/lib/filename";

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
