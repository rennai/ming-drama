import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, withAuth } from "@/lib/api";
import { getAdapters } from "@/lib/source";

const querySchema = z.object({
  q: z.string().min(1).max(120),
  /** 指定单源搜索（默认并发全部） */
  source: z.string().optional(),
});

/**
 * 全站多来源并发搜索：逐源上屏，单源失败不影响其它源（design.md §5.4）。
 * App 搜索兜底与上新补搜在真实取源层内部完成（见 docs/source-spec.md）。
 */
export const GET = withAuth(async ({ req }) => {
  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) return jsonError("INVALID_PARAMS", "参数不合法", 400);
  const { q, source } = parsed.data;
  const adapters = source
    ? getAdapters().filter((a) => a.id === source)
    : getAdapters();
  const settled = await Promise.allSettled(adapters.map((a) => a.search(q)));
  const groups = settled.map((r, i) => {
    const adapter = adapters[i]!;
    if (r.status === "fulfilled") return r.value;
    return {
      source: adapter.id,
      sourceLabel: adapter.label,
      items: [],
      hasMore: false,
      failed: true,
    };
  });
  return NextResponse.json({ query: q, groups });
});
