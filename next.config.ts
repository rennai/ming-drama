import { networkInterfaces } from "node:os";
import type { NextConfig } from "next";

/**
 * 软解库与解码器的带指纹地址：/software/avplayer/v/<16 位指纹>/…
 * 指纹是文件内容算出来的（scripts/stage-soft-player.mjs 生成），内容不变指纹就不变，
 * 所以这类地址可以让浏览器一直缓存，只有更新后才重新下载。
 * 真实文件在 /software/avplayer/ 下；下面把它指回去，并给带指纹的地址加上永久缓存头。
 */
const SOFT_ASSET_VERSIONED = "/software/avplayer/v/:rev([0-9a-f]{16})/:path*";

/**
 * 开发模式允许访问 dev 资源（含 /_next/hmr）的来源主机名：
 * 手机经局域网 IP 访问 `next dev` 时，浏览器会携带该 IP 的 Origin，未放行会被 403 拦截并阻断客户端水合。
 * 自动读取本机非回环 IPv4（避免硬编码个人内网 IP），也支持 MINGDRAMA_DEV_ORIGINS（逗号分隔）追加自定义域名。
 */
function resolveDevOrigins(): string[] {
  const origins = new Set<string>();
  try {
    for (const list of Object.values(networkInterfaces())) {
      for (const iface of list ?? []) {
        if (!iface.internal && iface.family === "IPv4") {
          origins.add(iface.address);
        }
      }
    }
  } catch {
    // 受限环境无法枚举网卡时静默回退
  }
  for (const item of (process.env.MINGDRAMA_DEV_ORIGINS ?? "").split(",")) {
    const host = item.trim();
    if (host) origins.add(host);
  }
  return [...origins];
}

const nextConfig: NextConfig = {
  // 自托管部署形态：standalone 输出，配合 Dockerfile 使用
  output: "standalone",
  // 站点封面使用原生 <img>（PosterImg）直出，不走 Next.js 服务端图片优化，排除未使用的 sharp/libvips（省 ~19MB 镜像体积）
  images: { unoptimized: true },
  outputFileTracingExcludes: {
    "*": ["node_modules/sharp/**", "node_modules/@img/**", "node_modules/.pnpm/sharp*/**", "node_modules/.pnpm/@img+*/**"],
  },
  // 仅开发环境生效，允许局域网设备调试
  allowedDevOrigins: resolveDevOrigins(),
  // 元数据接口轻量；私有站不用 ISR/预取（tech-stack 落地资源防护）
  poweredByHeader: false,
  serverExternalPackages: ["better-sqlite3", "jsdom"],
  // Tailwind 走 Turbopack 原生加载器（官方脚手架形态），不再经 PostCSS
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async rewrites() {
    return [{ source: SOFT_ASSET_VERSIONED, destination: "/software/avplayer/:path*" }];
  },
  // 播放页视频直连 CDN，无 Referer（migration.md §14）；此处只约束本站自身响应头
  async headers() {
    return [
      {
        source: SOFT_ASSET_VERSIONED,
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/:path*",
        headers: [
          // 严格隔离本站 referrer，避免媒体请求带上本站 Referer 被 CDN 403
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
};

export default nextConfig;
