import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, withAuth } from "@/lib/api";
import { pickDefaultChannel } from "@/lib/channel";
import { getAdapter, getCatalogCached } from "@/lib/source";

const querySchema = z.object({
  category: z.string().optional(),
  genre: z.string().default(""),
  page: z.coerce.number().int().min(1).default(1),
  sort: z.enum(["hot", "new"]).default("hot"),
  source: z.string().optional(),
});

/** 目录/榜单/题材筛选/翻页（服务器代理上游请求与签名） */
export const GET = withAuth(async ({ req }) => {
  const parsed = querySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams),
  );
  if (!parsed.success) return jsonError("INVALID_PARAMS", "参数不合法", 400);
  const { category, genre, page, sort, source } = parsed.data;
  const adapter = getAdapter(source);
  if (!adapter) return jsonError("SOURCE_NOT_FOUND", "来源不存在或未启用", 404);
  const effectiveCategory =
    category ||
    pickDefaultChannel(adapter.channels?.() ?? [])?.id ||
    adapter.categories()[0] ||
    "ai-drama";
  try {
    const result = await getCatalogCached(adapter, {
      category: effectiveCategory,
      genre: genre || undefined,
      page,
      sort,
    });
    return NextResponse.json(result);
  } catch (e) {
    // 降级：上游失败返回空列表 + failed 标记（列表缓存与降级显示）
    return NextResponse.json({
      items: [],
      page,
      hasMore: false,
      source: adapter.id,
      failed: true,
      message: e instanceof Error ? e.message : "上游获取失败",
    });
  }
});
