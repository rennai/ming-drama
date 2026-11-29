import type { MetadataRoute } from "next";

/** 应用清单（design.md §5.12：仅 manifest，不引入 Service Worker） */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "MingDrama",
    short_name: "MingDrama",
    description: "自托管的多人短剧点播网站",
    id: "/",
    start_url: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#0A0A0D",
    theme_color: "#0A0A0D",
    lang: "zh-CN",
    icons: [
      { src: "/icons/ming-drama-icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/ming-drama-icon-512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icons/ming-drama-icon-192-maskable.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/icons/ming-drama-icon-512-maskable.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
