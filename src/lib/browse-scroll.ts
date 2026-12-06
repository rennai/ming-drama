/**
 * 找剧页（/browse）内部滚动容器 .body 的滚动位置恢复：
 *  - 按规范化查询串保存 { scrollTop, genresExpanded }（内存 Map + sessionStorage 兜底，上限 20 条）；
 *  - 进详情（点击剧卡）或浏览器前进/后退（popstate）允许恢复；
 *  - 点击导航栏重置或页内切换筛选/翻页时清除恢复许可，保证新进入从顶部开始。
 */

export interface BrowseScrollSnapshot {
  scrollTop: number;
  genresExpanded: boolean;
}

export interface HomeScrollSnapshot {
  scrollTop: number;
  board: string;
  activeIdx: number;
}

const SNAP_KEY = "mingdrama:browseScroll";
const ALLOW_KEY = "mingdrama:browseRestore";
const HOME_SNAP_KEY = "mingdrama:homeScroll";
const HOME_ALLOW_KEY = "mingdrama:homeRestore";
const MAX_ENTRIES = 20;

const snapshots = new Map<string, BrowseScrollSnapshot>();
let hydrated = false;
let restoreAllowed = false;
let homeSnapshot: HomeScrollSnapshot | null = null;
let homeRestoreAllowed = false;
let popstateBound = false;

function hydrate(): void {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  try {
    restoreAllowed = window.sessionStorage.getItem(ALLOW_KEY) === "1";
    homeRestoreAllowed = window.sessionStorage.getItem(HOME_ALLOW_KEY) === "1";
    const rawHome = window.sessionStorage.getItem(HOME_SNAP_KEY);
    if (rawHome) {
      const parsedHome = JSON.parse(rawHome) as Partial<HomeScrollSnapshot>;
      if (parsedHome && typeof parsedHome.scrollTop === "number") {
        homeSnapshot = {
          scrollTop: Math.max(0, parsedHome.scrollTop),
          board: typeof parsedHome.board === "string" ? parsedHome.board : "",
          activeIdx: typeof parsedHome.activeIdx === "number" ? Math.max(0, parsedHome.activeIdx) : 0,
        };
      }
    }
    const raw = window.sessionStorage.getItem(SNAP_KEY);
    if (!raw) return;
    const entries = JSON.parse(raw) as [string, BrowseScrollSnapshot][];
    if (!Array.isArray(entries)) return;
    for (const [k, v] of entries) {
      if (typeof k === "string" && v && typeof v.scrollTop === "number") {
        snapshots.set(k, { scrollTop: Math.max(0, v.scrollTop), genresExpanded: Boolean(v.genresExpanded) });
      }
    }
  } catch {
    /* 隐私模式或数据损坏时忽略 */
  }
}

function persistSnapshots(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(SNAP_KEY, JSON.stringify(Array.from(snapshots.entries())));
  } catch {
    /* ignore */
  }
}

function persistHomeSnapshot(): void {
  if (typeof window === "undefined") return;
  try {
    if (homeSnapshot) window.sessionStorage.setItem(HOME_SNAP_KEY, JSON.stringify(homeSnapshot));
    else window.sessionStorage.removeItem(HOME_SNAP_KEY);
  } catch {
    /* ignore */
  }
}

function setRestoreAllowed(allowed: boolean): void {
  hydrate();
  restoreAllowed = allowed;
  if (typeof window === "undefined") return;
  try {
    if (allowed) window.sessionStorage.setItem(ALLOW_KEY, "1");
    else window.sessionStorage.removeItem(ALLOW_KEY);
  } catch {
    /* ignore */
  }
}

function setHomeRestoreAllowed(allowed: boolean): void {
  hydrate();
  homeRestoreAllowed = allowed;
  if (typeof window === "undefined") return;
  try {
    if (allowed) window.sessionStorage.setItem(HOME_ALLOW_KEY, "1");
    else window.sessionStorage.removeItem(HOME_ALLOW_KEY);
  } catch {
    /* ignore */
  }
}

function ensurePopstateListener(): void {
  if (popstateBound || typeof window === "undefined") return;
  popstateBound = true;
  window.addEventListener("popstate", () => {
    setRestoreAllowed(true);
    setHomeRestoreAllowed(true);
  });
}

if (typeof window !== "undefined") {
  ensurePopstateListener();
}

export function saveBrowseScroll(queryKey: string, snapshot: BrowseScrollSnapshot): void {
  hydrate();
  ensurePopstateListener();
  const normalized: BrowseScrollSnapshot = {
    scrollTop: Math.max(0, Math.round(snapshot.scrollTop)),
    genresExpanded: Boolean(snapshot.genresExpanded),
  };
  snapshots.delete(queryKey);
  if (snapshots.size >= MAX_ENTRIES) {
    const oldest = snapshots.keys().next().value;
    if (oldest !== undefined) snapshots.delete(oldest);
  }
  snapshots.set(queryKey, normalized);
  persistSnapshots();
}

export function markBrowseLeaveToDetail(): void {
  ensurePopstateListener();
  setRestoreAllowed(true);
}

export function clearBrowseRestore(): void {
  setRestoreAllowed(false);
}

export function resetBrowseScrollKey(queryKey: string): void {
  hydrate();
  if (snapshots.delete(queryKey)) {
    persistSnapshots();
  }
}

/** 只读查看待恢复快照（兼容 React StrictMode 双重初始化，实际消费后由调用方清标记） */
export function peekBrowseScroll(queryKey: string): BrowseScrollSnapshot | null {
  hydrate();
  ensurePopstateListener();
  if (!restoreAllowed) return null;
  return snapshots.get(queryKey) ?? null;
}

/** 首页（/）：保存滚动位置与 Tab / Hero 焦点快照 */
export function saveHomeScroll(snapshot: HomeScrollSnapshot): void {
  hydrate();
  ensurePopstateListener();
  homeSnapshot = {
    scrollTop: Math.max(0, Math.round(snapshot.scrollTop)),
    board: snapshot.board,
    activeIdx: Math.max(0, snapshot.activeIdx),
  };
  persistHomeSnapshot();
}

export function markHomeLeaveToDetail(): void {
  ensurePopstateListener();
  setHomeRestoreAllowed(true);
}

export function clearHomeRestore(): void {
  setHomeRestoreAllowed(false);
}

export function peekHomeScroll(): HomeScrollSnapshot | null {
  hydrate();
  ensurePopstateListener();
  if (!homeRestoreAllowed) return null;
  return homeSnapshot;
}

/** 测试用：重置内存与 sessionStorage */
export function resetBrowseScrollForTest(): void {
  snapshots.clear();
  homeSnapshot = null;
  hydrated = false;
  restoreAllowed = false;
  homeRestoreAllowed = false;
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.removeItem(SNAP_KEY);
      window.sessionStorage.removeItem(ALLOW_KEY);
      window.sessionStorage.removeItem(HOME_SNAP_KEY);
      window.sessionStorage.removeItem(HOME_ALLOW_KEY);
    } catch {
      /* ignore */
    }
  }
}
