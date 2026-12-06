import { NextRequest, NextResponse } from "next/server";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isFixedData } from "@/lib/env";

/**
 * 固定数据模式的本地测试视频（供播放/下载 e2e 用；生产 404）。
 * 文件由 tests/global-setup.ts 从仓库内置资产 tests/assets/mingdrama-test.mp4 复制到 MINGDRAMA_DATA_DIR/media/。
 */
export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  if (!isFixedData()) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  const { path: parts } = await ctx.params;
  const rel = parts.join("/");
  if (rel.includes("..")) return NextResponse.json({ error: "BAD_PATH" }, { status: 400 });
  const dir = path.join(process.env.MINGDRAMA_DATA_DIR ?? "data", "media");
  const file = path.join(dir, rel);
  if (!file.startsWith(dir) || !existsSync(file)) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
  const buf = readFileSync(file);
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "content-type": "video/mp4",
      "accept-ranges": "none",
      "cache-control": "no-store",
    },
  });
}
