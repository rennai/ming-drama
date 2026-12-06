"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { BrandMark } from "@/components/brand-mark";
import { Ic } from "@/components/icons";
import { useSession } from "@/components/providers";
import { clearBrowseRestore, clearHomeRestore } from "@/lib/browse-scroll";

/** 记录当前 SPA 会话是否已从站内其他页面导航过来（用于播放页区分「站内点播自动起播」与「直达 URL 待播」） */
let visitedNonPlayRoute = false;
export function hasVisitedNonPlayRoute(): boolean {
  return visitedNonPlayRoute;
}

/** 最近一次非播放页的完整站内路径（含 search，含 ?source=）；模块级 + sessionStorage 兜底（design.md §4.4 返回来源） */
const LAST_NON_PLAY_KEY = "mingdrama:lastNonPlayPath";
let lastNonPlayPath = "";

/** 写入最近一次非播放页路径：SiteShell 挂载时与找剧/搜索页 syncUrl（replaceState 改变查询串）时同步调用 */
export function recordNonPlayPath(full: string) {
  if (!full || full.startsWith("/play")) return;
  lastNonPlayPath = full;
  try {
    sessionStorage.setItem(LAST_NON_PLAY_KEY, full);
  } catch {
    /* 隐私模式或存储受限时忽略 */
  }
}

/** 读取播放页返回目标：优先本次会话记录，其次跨刷新的 sessionStorage 兜底 */
export function readLastNonPlayPath(): string {
  if (lastNonPlayPath) return lastNonPlayPath;
  try {
    return sessionStorage.getItem(LAST_NON_PLAY_KEY) ?? "";
  } catch {
    return "";
  }
}

/** 导航定义（文案用原型：首页、找剧、搜索、我的） */
const NAV_MAIN: [string, string, string][] = [
  ["home", "house", "首页"],
  ["browse", "layout-grid", "找剧"],
  ["search", "search", "搜索"],
];
const NAV_MINE: [string, string, string][] = [
  ["history", "history", "历史播放"],
  ["favorites", "heart", "收藏与上新"],
  ["downloads", "download", "下载历史"],
  ["settings", "settings", "个人设置"],
];
const TABS: [string, string, string][] = [
  ["home", "house", "首页"],
  ["browse", "layout-grid", "找剧"],
  ["search", "search", "搜索"],
  ["mine", "user", "我的"],
];
const MINE_SUBROUTES = new Set(["mine", "history", "favorites", "downloads", "settings", "admin"]);

const PATH: Record<string, string> = {
  home: "/",
  browse: "/browse",
  search: "/search",
  history: "/history",
  favorites: "/favorites",
  downloads: "/downloads",
  settings: "/settings",
  admin: "/admin/users",
  mine: "/mine",
  login: "/login",
};

export function routeKey(pathname: string): string {
  if (pathname === "/") return "home";
  if (pathname.startsWith("/browse")) return "browse";
  if (pathname.startsWith("/search")) return "search";
  if (pathname.startsWith("/series")) return "series";
  if (pathname.startsWith("/play")) return "play";
  if (pathname.startsWith("/history")) return "history";
  if (pathname.startsWith("/favorites")) return "favorites";
  if (pathname.startsWith("/downloads")) return "downloads";
  if (pathname.startsWith("/settings")) return "settings";
  if (pathname.startsWith("/admin")) return "admin";
  if (pathname.startsWith("/mine")) return "mine";
  return "home";
}

const MHEAD_CONF: Record<string, { title?: string; back?: string; brand?: boolean }> = {
  home: { brand: true },
  browse: { title: "找剧" },
  search: { title: "搜索" },
  history: { title: "历史播放", back: "mine" },
  favorites: { title: "收藏与上新", back: "mine" },
  downloads: { title: "下载历史", back: "mine" },
  settings: { title: "个人设置", back: "mine" },
  admin: { title: "管理后台", back: "mine" },
  mine: { title: "我的" },
};

export function SiteShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const route = routeKey(pathname);
  const { me } = useSession();
  const isAdmin = me?.user.role === "admin";

  useEffect(() => {
    if (route !== "play") {
      visitedNonPlayRoute = true;
      // 记录最近一次非播放页完整路径（含 search），播放页返回时兜底跳回（design.md §4.4）
      const full = `${pathname}${typeof window !== "undefined" ? window.location.search : ""}`;
      recordNonPlayPath(full);
    }
  }, [route, pathname]);

  const go = (r: string) => {
    clearBrowseRestore();
    clearHomeRestore();
    if (r === "browse" && route === "browse") {
      document.querySelector<HTMLElement>(".body")?.scrollTo({ top: 0, behavior: "smooth" });
      window.dispatchEvent(new Event("mingdrama:browse-reset"));
    } else if (r === "home" && route === "home") {
      document.querySelector<HTMLElement>(".body")?.scrollTo({ top: 0, behavior: "smooth" });
    }
    router.push(PATH[r] ?? "/");
  };

  const N = (r: string, ic: string, n: string) => (
    <button key={r} className={route === r ? "on" : ""} onClick={() => go(r)}>
      <Ic n={ic} s={16} /> {n}
    </button>
  );

  const conf = MHEAD_CONF[route];
  const mhead = conf ? (
    conf.back ? (
      <div className="mhead sub">
        <button className="dback" onClick={() => go(conf.back!)}>
          <Ic n="chevron-left" s={16} />
        </button>
        <span className="mlogo">{conf.title!}</span>
      </div>
    ) : (
      <div className="mhead">
        {conf.brand ? (
          <span className="mlogo brand">
            <BrandMark h={16} />
            <span>
              Ming<i>Drama</i>
            </span>
          </span>
        ) : (
          <span className="mlogo">{conf.title!}</span>
        )}
      </div>
    )
  ) : null;

  return (
    <div className="shell">
      {route !== "play" && (
        <aside className="side">
          <div className="slogo" onClick={() => go("home")}>
            <BrandMark h={18} />
            <span>
              Ming<i>Drama</i>
            </span>
          </div>
          <div className="nav">
            {NAV_MAIN.map(([r, i, n]) => N(r, i, n))}
            <div className="lab">我 的</div>
            {NAV_MINE.map(([r, i, n]) => N(r, i, n))}
            {isAdmin && (
              <>
                <div className="lab">管 理</div>
                {N("admin", "wrench", "管理后台")}
              </>
            )}
            <button
              onClick={async () => {
                await fetch("/api/auth/logout", { method: "POST" });
                window.location.href = "/login";
              }}
            >
              <Ic n="log-out" s={16} /> 退出登录
            </button>
          </div>
          <div className="userblk" onClick={() => go("settings")} title="个人设置">
            <span className="mava">{(me?.user.name ?? "明").slice(0, 1)}</span>
            <span className="un">
              <b>{me?.user.name ?? ""}</b>
              <i>
                {me?.user.role === "admin" ? "超管 · 已登录" : "用户 · 已登录"}
              </i>
            </span>
          </div>
        </aside>
      )}
      <main className="main">
        {route !== "play" && mhead}
        <div className={"body" + (route === "play" ? " bodyplay" : "")}>{children}</div>
        {route !== "play" && (
          <div className="tabbar">
            {TABS.map(([r, i, n]) => (
              <button
                key={r}
                className={
                  route === r ||
                  (route === "series" && r === "browse") ||
                  (r === "mine" && MINE_SUBROUTES.has(route))
                    ? "on"
                    : ""
                }
                onClick={() => go(r)}
              >
                <Ic n={i} s={17} />
                {n}
              </button>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
