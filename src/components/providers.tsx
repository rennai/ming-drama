"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { api, type Me, type Prefs } from "@/lib/client";

/** 全局 Provider：Toast + 会话/个人偏好上下文 */

const THEME_STORAGE_KEY = "mingdrama:theme";
const SCALE_STORAGE_KEY = "mingdrama:scale";

function readCachedTheme(): Prefs["theme"] | null {
  try {
    const v = window.localStorage.getItem(THEME_STORAGE_KEY);
    return v === "system" || v === "light" || v === "dark" ? v : null;
  } catch {
    return null;
  }
}

function writeCachedTheme(theme: Prefs["theme"]) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    /* 隐私模式或存储受限时忽略 */
  }
}

function readCachedScale(): Prefs["uiScale"] | null {
  try {
    const v = window.localStorage.getItem(SCALE_STORAGE_KEY);
    return v === "normal" || v === "large" ? v : null;
  } catch {
    return null;
  }
}

function writeCachedScale(scale: Prefs["uiScale"]) {
  try {
    window.localStorage.setItem(SCALE_STORAGE_KEY, scale);
  } catch {
    /* 隐私模式或存储受限时忽略 */
  }
}

const ToastCtx = createContext<(msg: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

interface SessionCtx {
  me: Me | null;
  refreshMe: () => Promise<void>;
  prefs: Prefs;
  setPrefs: (patch: Partial<Prefs>) => void;
}

const emptyPrefs: Prefs = {
  theme: "system",
  uiScale: "normal",
  defaultQuality: "auto",
  speedStep: 0.5,
  downloadTemplate: "{剧名}/第{集}集-{标题}",
  notifyNewEp: true,
};

const SessionCtxObj = createContext<SessionCtx>({
  me: null,
  refreshMe: async () => {},
  prefs: emptyPrefs,
  setPrefs: () => {},
});
export const useSession = () => useContext(SessionCtxObj);

export function Providers({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [toast, setToast] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((m: string) => {
    setToast(m);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(""), 1700);
  }, []);
  const [me, setMe] = useState<Me | null>(null);
  const [prefs, setPrefsState] = useState<Prefs>(emptyPrefs);
  // 标记偏好是否已由服务端或用户交互确认，避免水合首帧用默认 system 冲掉防闪脚本设好的模式
  const [prefsSynced, setPrefsSynced] = useState(false);

  const refreshMe = useCallback(async () => {
    try {
      const m = await api.get<Me>("/api/auth/me");
      setMe(m);
    } catch {
      /* 未登录或网络错误 */
    }
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.pathname.startsWith("/login")) return;
    api.get<Me>("/api/auth/me").then(setMe).catch(() => {});
    api.get<{ prefs: Prefs }>("/api/me/prefs")
      .then((r) => {
        const uiScale: Prefs["uiScale"] = r.prefs.uiScale === "large" ? "large" : "normal";
        setPrefsState({ ...r.prefs, uiScale });
        writeCachedTheme(r.prefs.theme);
        writeCachedScale(uiScale);
        setPrefsSynced(true);
      })
      .catch(() => {});
  }, []);

  const setPrefs = useCallback(
    (patch: Partial<Prefs>) => {
      setPrefsState((p) => ({ ...p, ...patch }));
      if (patch.theme) {
        writeCachedTheme(patch.theme);
        setPrefsSynced(true);
      }
      if (patch.uiScale) {
        writeCachedScale(patch.uiScale);
        setPrefsSynced(true);
      }
      api.put("/api/me/prefs", patch).catch((e) => {
        show(e?.message ?? "偏好保存失败");
      });
    },
    [show],
  );

  // 明暗模式、字号尺度与路由级 theme-color：跟随系统 / 浅 / 深，播放页切换纯黑 #000000 消除亮暗断层
  useEffect(() => {
    const root = document.documentElement;
    const activeTheme = prefsSynced ? prefs.theme : (readCachedTheme() ?? prefs.theme);
    const activeScale: Prefs["uiScale"] = prefsSynced
      ? (prefs.uiScale ?? "normal")
      : (readCachedScale() ?? prefs.uiScale ?? "normal");
    const isPlay = (pathname?.startsWith("/play") || pathname?.startsWith("/tv")) ?? false;
    const apply = () => {
      const dark =
        activeTheme === "dark" ||
        (activeTheme === "system" && !window.matchMedia("(prefers-color-scheme: light)").matches);
      root.dataset.mode = dark ? "dark" : "light";
      root.dataset.scale = activeScale;
      if (isPlay) root.dataset.play = "1";
      else delete root.dataset.play;
      const themeColor = isPlay ? "#000000" : dark ? "#0a0a0d" : "#f5f4f0";
      document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
        m.content = themeColor;
      });
    };
    apply();
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [prefs.theme, prefs.uiScale, prefsSynced, pathname]);

  return (
    <ToastCtx.Provider value={show}>
      <SessionCtxObj.Provider value={{ me, refreshMe, prefs, setPrefs }}>
        {children}
        {toast && <div className="toast">{toast}</div>}
      </SessionCtxObj.Provider>
    </ToastCtx.Provider>
  );
}
