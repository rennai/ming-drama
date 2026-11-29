import { describe, expect, it } from "vitest";
import { calcVisiblePages } from "@/lib/pagination";

describe("找剧页分页窗口计算（calcVisiblePages）", () => {
  it("已知总页数：只有 1 页时只显示 [1]，不再多出第 2/3 页", () => {
    expect(calcVisiblePages({ page: 1, hasMore: false, totalPages: 1 })).toEqual([1]);
  });

  it("已知总页数：只有 2 页时，第 1 页与第 2 页都只显示 [1, 2]，绝不多出第 3 页", () => {
    expect(calcVisiblePages({ page: 1, hasMore: true, totalPages: 2 })).toEqual([1, 2]);
    expect(calcVisiblePages({ page: 2, hasMore: false, totalPages: 2 })).toEqual([1, 2]);
  });

  it("已知总页数：多页时保持 3 页滑窗，尾页窗口左移不多出空页", () => {
    expect(calcVisiblePages({ page: 1, hasMore: true, totalPages: 5 })).toEqual([1, 2, 3]);
    expect(calcVisiblePages({ page: 2, hasMore: true, totalPages: 5 })).toEqual([1, 2, 3]);
    expect(calcVisiblePages({ page: 3, hasMore: true, totalPages: 5 })).toEqual([2, 3, 4]);
    expect(calcVisiblePages({ page: 4, hasMore: true, totalPages: 5 })).toEqual([3, 4, 5]);
    expect(calcVisiblePages({ page: 5, hasMore: false, totalPages: 5 })).toEqual([3, 4, 5]);
  });

  it("未知总页数（如游标型来源）：仅在确认存在下一页时展示 page + 1，绝不臆造 page + 2", () => {
    expect(calcVisiblePages({ page: 1, hasMore: false })).toEqual([1]);
    expect(calcVisiblePages({ page: 1, hasMore: true })).toEqual([1, 2]);
    expect(calcVisiblePages({ page: 2, hasMore: false })).toEqual([1, 2]);
    expect(calcVisiblePages({ page: 2, hasMore: true })).toEqual([1, 2, 3]);
    expect(calcVisiblePages({ page: 3, hasMore: false })).toEqual([1, 2, 3]);
    expect(calcVisiblePages({ page: 3, hasMore: true })).toEqual([2, 3, 4]);
    expect(calcVisiblePages({ page: 4, hasMore: false })).toEqual([2, 3, 4]);
  });

  it("直开越界 URL（page > totalPages）：保留当前页高亮以便返回，同时不继续多出下一页", () => {
    expect(calcVisiblePages({ page: 2, hasMore: false, totalPages: 1 })).toEqual([1, 2]);
    expect(calcVisiblePages({ page: 5, hasMore: false, totalPages: 2 })).toEqual([3, 4, 5]);
  });
});
