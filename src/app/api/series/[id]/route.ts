import { NextResponse } from "next/server";
import { jsonError, withAuth } from "@/lib/api";
import { getAdapterFromQuery } from "@/lib/source";

/** 剧集详情：元信息 + 选集 + 公开数据（design.md §5.5）；来源按 ?source= 选 */
export const GET = withAuth<{ id: string }>(async ({ req, params }) => {
  const adapter = getAdapterFromQuery(req.nextUrl.searchParams);
  if (!adapter) return jsonError("NO_SOURCE", "没有可用来源", 503);
  try {
    const detail = await adapter.detail(params.id);
    adapter.prefetchPlay?.(params.id);
    return NextResponse.json(detail);
  } catch (e) {
    return jsonError(
      "DETAIL_FAILED",
      e instanceof Error ? e.message : "详情获取失败",
      502,
    );
  }
});
