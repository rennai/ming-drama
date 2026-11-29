import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api";
import { getConfig } from "@/lib/config";

/** 热门搜索词（原型外观保留；内容由系统配置填充，design.md §9 定论） */
export const GET = withAuth(async () => {
  return NextResponse.json({ hotwords: getConfig<string[]>("hotwords", []) });
});
