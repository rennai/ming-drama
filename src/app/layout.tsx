import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Providers } from "@/components/providers";

export const metadata: Metadata = {
  title: "MingDrama（小明短剧）",
  description: "自托管的多人短剧点播网站",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/icons/ming-drama-favicon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "any" },
      { url: "/icons/ming-drama-icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/ming-drama-icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: "/apple-touch-icon.png",
  },
  appleWebApp: {
    capable: true,
    // 不使用 black-translucent：iOS 独立窗口下该旧标签会把 WKWebView 整体上移一个状态栏高度并在底部裁出 ~60pt 不可绘制黑边
    title: "MingDrama",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0d" },
    { media: "(prefers-color-scheme: light)", color: "#f5f4f0" },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

/** 首帧同步初始化明暗模式、字号尺度与 theme-color，避免浅色/大字/播放页在服务端偏好加载前闪动（FOUC） */
const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("mingdrama:theme")||"system";var l=t==="light"||(t==="system"&&window.matchMedia("(prefers-color-scheme: light)").matches);var s=localStorage.getItem("mingdrama:scale");var p=location.pathname.indexOf("/play")===0||location.pathname.indexOf("/tv")===0;var root=document.documentElement;root.dataset.mode=l?"light":"dark";root.dataset.scale=s==="large"?"large":"normal";if(p)root.dataset.play="1";else delete root.dataset.play;var c=p?"#000000":(l?"#f5f4f0":"#0a0a0d");var sync=function(){document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.content=c;});};sync();document.addEventListener("DOMContentLoaded",sync,{once:true});}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" data-theme="amber" data-mode="dark" data-scale="normal" suppressHydrationWarning>
      <head>
        <script id="theme-init" dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <div className="vp">
          <Providers>
            <div className="app">{children}</div>
          </Providers>
        </div>
      </body>
    </html>
  );
}
