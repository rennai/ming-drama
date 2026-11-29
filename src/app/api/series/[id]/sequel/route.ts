import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api";
import { getAdapterFromQuery } from "@/lib/source";

/** 查找下一季：疑似续作列表（design.md §5.5）；来源按 ?source= 选 */
export const GET = withAuth<{ id: string }>(async ({ req, params }) => {
  const adapter = getAdapterFromQuery(req.nextUrl.searchParams);
  if (!adapter) return NextResponse.json({ items: [] });
  const items = await adapter.sequel(params.id).catch(() => []);
  return NextResponse.json({ items });
});
