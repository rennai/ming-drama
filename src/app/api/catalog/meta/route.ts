import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api";
import { listSources } from "@/lib/source";

/** 目录元信息：可用来源及各自支持的筛选项（题材、排序；来源受系统配置约束） */
export const GET = withAuth(async () => {
  return NextResponse.json({ sources: listSources() });
});
