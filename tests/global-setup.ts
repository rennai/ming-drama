import { execSync } from "node:child_process";
import { existsSync, copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";

/**
 * Playwright 全局准备（服务器已由 webServer 命令以 fresh 构建启动）：
 *  1. 校验 standalone 静态资源（postbuild 复制成功）
 *  2. 生成本地测试视频（固定模式播放/下载用；ffmpeg 可用时）
 * 注意：fresh 构建与清库都在 webServer 命令内完成（Playwright 先起 webServer
 * 再跑 globalSetup，二者必须发生在服务器启动之前，见 playwright.config.ts）。
 */
export default function globalSetup(): void {
  const root = process.cwd();
  const standaloneStatic = path.join(root, ".next", "standalone", ".next", "static");
  if (!existsSync(standaloneStatic)) {
    throw new Error("构建产物缺少 .next/standalone/.next/static（postbuild 复制失败）");
  }
  // 测试视频（2 秒黑帧 H.264）：优先复制仓库内置资产（零依赖），无资产时回退系统 ffmpeg 现场生成
  const dataDir = path.join(root, ".testrun", "data");
  const mediaDir = path.join(dataDir, "media");
  mkdirSync(mediaDir, { recursive: true });
  const video = path.join(mediaDir, "mingdrama-test.mp4");
  if (!existsSync(video)) {
    const bundled = path.join(root, "tests", "assets", "mingdrama-test.mp4");
    if (existsSync(bundled)) {
      copyFileSync(bundled, video);
    } else {
      try {
        execSync(
          `ffmpeg -y -loglevel error -f lavfi -i color=c=black:s=360x640:d=2 -r 24 -pix_fmt yuv420p -c:v libx264 "${video}"`,
          { cwd: root, stdio: "ignore" },
        );
      } catch {
        console.warn("[global-setup] 测试视频缺失且 ffmpeg 不可用，播放 e2e 将失败");
      }
    }
  }
}
