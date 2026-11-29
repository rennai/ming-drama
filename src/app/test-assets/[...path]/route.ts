import { NextRequest, NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { getTestAssetsDir, isFixedData } from "@/lib/env";

const MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/**
 * 固定数据模式的测试素材（原型海报/头像）。
 * 仅 MINGDRAMA_FIXED_DATA=1 且配置了 MINGDRAMA_TEST_ASSETS_DIR 时可用；
 * 只读目录内文件，防目录穿越；生产环境 404（原型图片不进版本库、不进产物）。
 */
export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  const dir = getTestAssetsDir();
  if (!isFixedData() || !dir) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
  const { path: parts } = await ctx.params;
  const rel = parts.map((p) => p.replaceAll("\\", "")).join("/");
  if (rel.includes("..") || rel.startsWith("/")) {
    return NextResponse.json({ error: "BAD_PATH" }, { status: 400 });
  }
  const file = path.join(dir, rel);
  if (!file.startsWith(dir)) {
    return NextResponse.json({ error: "BAD_PATH" }, { status: 400 });
  }
  try {
    const buf = await readFile(file);
    const ext = path.extname(file).toLowerCase();
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "content-type": MIME[ext] ?? "application/octet-stream",
        "cache-control": "public, max-age=3600",
      },
    });
  } catch {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
}
