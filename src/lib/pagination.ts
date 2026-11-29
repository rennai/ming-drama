/**
 * 找剧页分页窗口计算（纯函数，供页面与单元测试共用）。
 *
 * 规则：
 *  - 已知 totalPages 时，有效页码上界不超过 totalPages（若用户直开越界 URL 如 ?page=2，上界至少包含当前页以保持高亮与可返回）；
 *  - 未知 totalPages（如西饭游标式分页）时，hasMore=true 仅确认下一页存在，绝不凭空多展示 page + 2；hasMore=false 时上界即为当前页；
 *  - 窗口最多展示 windowSize（默认 3）个连续页码，靠近尾页时窗口左移保持紧凑稳定。
 */
export function calcVisiblePages(opts: {
  page: number;
  hasMore: boolean;
  totalPages?: number;
  windowSize?: number;
}): number[] {
  const page = Number.isFinite(opts.page) ? Math.max(1, Math.floor(opts.page)) : 1;
  const windowSize = Number.isFinite(opts.windowSize) ? Math.max(1, Math.floor(opts.windowSize!)) : 3;
  const knownTotal =
    typeof opts.totalPages === "number" && Number.isFinite(opts.totalPages) && opts.totalPages >= 1
      ? Math.floor(opts.totalPages)
      : undefined;

  const upper =
    knownTotal !== undefined
      ? Math.max(knownTotal, opts.hasMore ? page + 1 : page)
      : opts.hasMore
        ? page + 1
        : page;

  const end = Math.min(upper, Math.max(windowSize, page + 1));
  const start = Math.max(1, end - windowSize + 1);
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}
