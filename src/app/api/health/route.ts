import { NextResponse } from "next/server";

/** 健康检查（放行：部署探活与测试 webServer 等待就绪） */
export function GET(): NextResponse {
  return NextResponse.json({ ok: true, name: "MingDrama" });
}
