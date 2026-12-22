"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useParams, useSearchParams, useRouter } from "next/navigation";
import { Ic } from "@/components/icons";
import { hasVisitedNonPlayRoute, readLastNonPlayPath, SiteShell } from "@/components/shell";
import { useSession, useToast } from "@/components/providers";
import { api, routeId, withSource, type Prefs } from "@/lib/client";
import { getSeriesPlayPref, patchSeriesPlayPref, seriesPrefKey } from "@/lib/series-play-prefs";
import type { PlayLinkResponse } from "@/lib/play-link";
import type { DownloadItem, SeriesDetail } from "@/lib/source/types";
import { saveMedia } from "@/lib/media/save";
import { usePlaySource } from "@/lib/media/use-play-source";
import { canPlayHevc, pickDecoder } from "@/lib/media/hevc";
import type { MediaControls } from "@/lib/media/media-controls";
import { resolveShortcutAction } from "@/lib/media/shortcuts";
import { startSoftPlayer } from "@/lib/media/soft-player";
import { fetchEncryptedMedia, keyFromHex } from "@/lib/media/cenc";
import { discardPredecrypted, peekPredecrypted, startPredecrypt } from "@/lib/media/predecrypt";
import {
  BOUNDARY_HINT_PULL_PX,
  SWIPE_LOCK_PX,
  computeSettleDuration,
  computeTrackOffset,
  computeVelocity,
  decideSwipeCommit,
  pushVelocitySample,
  type VelocitySample,
} from "@/lib/media/swipe-physics";
import { PlayProgress } from "./_components/play-progress";
import { EpisodePanel } from "./_components/episode-panel";
import { MoreSheet } from "./_components/more-sheet";
import { CastSheet } from "./_components/cast-sheet";
import { createPlayClock, fmtClock } from "./_components/use-play-clock";
import {
  copyTextToClipboard,
  detectCastSupport,
  resolveCastTarget,
  subscribeCastState,
  triggerNativeCast,
  type CastConnectionState,
  type CastSupport,
} from "@/lib/media/cast";
import { isLandscapeVideo, lockScreenLandscape, unlockScreenOrientation } from "@/lib/media/orientation";
import type { TvCommandPayload, TvDeviceSummary, TvPlaybackStatus } from "@/lib/tv-cast";

/**
 * 播放页（隐藏页，design.md §4.4 / §5.6）：
 *  - 自动连播与预热下一集常驻开启，不再在顶栏放置开关；
 *  - 倍速与清晰度均为点击循环切换，直接在按钮文字中展示当前档位，无弹出选择框；
 *  - 宽屏全视口沉浸影院：隐藏全局侧栏，工具条以图标为主，上/下一集图标位于倍速前；
 *    右侧为可折叠信息与完整分段选集栏；
 *  - 窄屏原生短剧 App 形态：无黑雾遮字幕全屏，三槽 1:1 跟手竖向翻页（惯性轻甩 + 边界橡皮筋
 *    + 反悔回弹 + 浮层联动 + 同剧零重载无闪切集），手势轴锁互斥（单击显隐 / 双击播停 /
 *    长按 2× / 左右滑 seek / 上下滑切集）。
 */

const SPEEDS = ["0.5×", "0.75×", "1.0×", "1.25×", "1.5×", "2.0×"];
const QUALITIES = ["auto", "1080P", "720P", "540P"] as const;
const RANGE_SIZE = 50;
const PRELOAD_TTL_MS = 8 * 60_000;
const RETRY_COOLDOWN_MS = 3_000;
const DETAIL_TTL_MS = 120_000;

/** 下一集预热缓存：切集时直接复用，省掉一次服务端取链往返 */
const preloadCache = new Map<string, { link: PlayLinkResponse; ts: number }>();
/** 在途取链请求去重表：避免预取与切集并发打重复 /link */
const linkInFlight = new Map<string, Promise<PlayLinkResponse>>();

function requestPlayLink(
  cacheKey: string,
  sid: string,
  ep: number,
  quality: string,
  source?: string,
  bypassCache = false,
  nativeHevc?: boolean,
): Promise<PlayLinkResponse> {
  if (!bypassCache) {
    const existing = linkInFlight.get(cacheKey);
    if (existing) return existing;
  }
  const promise = api
    .post<PlayLinkResponse>(withSource(`/api/series/${sid}/link`, source), {
      ep,
      quality,
      ...(bypassCache ? { refresh: true } : {}),
      ...(nativeHevc === undefined ? {} : { nativeHevc }),
    })
    .finally(() => {
      if (linkInFlight.get(cacheKey) === promise) linkInFlight.delete(cacheKey);
    });
  linkInFlight.set(cacheKey, promise);
  return promise;
}
/** 剧集详情与收藏态内存缓存：同剧进入/重挂载首帧即有封面与选集，消除黑屏闪烁 */
const detailCache = new Map<string, { data: SeriesDetail; ts: number }>();
const favCache = new Map<string, boolean>();

/** 跨 [ep] 动态路由重挂载保留「页内切集/连播自动起播」意图 */
let autoStartNextEp = false;

/** 跨集保留侧栏折叠、静音与音量状态 */
let lastPanelOpen = true;
let lastMuted = false;
/** 静音是否已被用户显式设置过（区分「初始 false」与「用户选择非静音」，服务端偏好恢复用） */
let lastMutedTouched = false;
let lastVolume: number | null = null;

/** 本次会话真正赋值过的音频偏好字段才写入 patch；无任何改动时返回 null（不触发 setPrefs） */
function audioPrefsPatch(): Partial<Prefs> | null {
  const patch: Partial<Prefs> = {};
  if (lastVolume !== null) patch.volume = lastVolume;
  if (lastMutedTouched) patch.muted = lastMuted;
  return patch.volume !== undefined || patch.muted !== undefined ? patch : null;
}

function readDetailCache(seriesKey: string): SeriesDetail | null {
  const hit = detailCache.get(seriesKey);
  if (!hit) return null;
  if (Date.now() - hit.ts > DETAIL_TTL_MS) {
    detailCache.delete(seriesKey);
    return null;
  }
  return hit.data;
}

function writeDetailCache(seriesKey: string, data: SeriesDetail): void {
  if (detailCache.size >= 16) {
    const oldest = detailCache.keys().next().value;
    if (oldest) detailCache.delete(oldest);
  }
  detailCache.set(seriesKey, { data, ts: Date.now() });
}

function readPreload(cacheKey: string): PlayLinkResponse | null {
  const hit = preloadCache.get(cacheKey);
  if (!hit) return null;
  if (Date.now() - hit.ts > PRELOAD_TTL_MS) {
    preloadCache.delete(cacheKey);
    return null;
  }
  return hit.link;
}

function writePreload(cacheKey: string, link: PlayLinkResponse): void {
  if (preloadCache.size >= 16) {
    const oldest = preloadCache.keys().next().value;
    if (oldest) preloadCache.delete(oldest);
  }
  preloadCache.set(cacheKey, { link, ts: Date.now() });
}

/** 读取元素当前计算后的 translateY 偏移，用于回弹中途二次落指无缝接住 */
function readTranslateY(el: HTMLElement | null): number {
  if (!el || typeof window === "undefined") return 0;
  const tf = window.getComputedStyle(el).transform;
  if (!tf || tf === "none") return 0;
  try {
    return new DOMMatrixReadOnly(tf).m42;
  } catch {
    const m = tf.match(/matrix\([^,]+,[^,]+,[^,]+,[^,]+,[^,]+,\s*([^)]+)\)/);
    return m ? Number(m[1]) || 0 : 0;
  }
}

const COMMIT_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const SNAP_EASING = "cubic-bezier(0.25, 1, 0.5, 1)";

interface EpLinkState {
  key: string;
  link: PlayLinkResponse | null;
  locked: boolean;
  failMsg: string;
  loading: boolean;
}

interface EpPlayState {
  key: string;
  started: boolean;
  playing: boolean;
  videoReady: boolean;
  soft: "idle" | "loading" | "active" | "failed";
  softFallbackUrl: string;
  softAttempt: number;
}

const emptyLinkState = (key: string): EpLinkState => ({
  key,
  link: null,
  locked: false,
  failMsg: "",
  loading: true,
});

const emptyPlayState = (key: string): EpPlayState => ({
  key,
  started: false,
  playing: false,
  videoReady: false,
  soft: "idle",
  softFallbackUrl: "",
  softAttempt: 0,
});

function shouldAutoPlayOnEnter(): boolean {
  return hasVisitedNonPlayRoute();
}

/** 实时读取系统「减少动态效果」偏好（用户可能中途开启，不缓存） */
function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 将视口指针坐标映射到舞台局部坐标系（顺时针旋转 90° 时：+x = +clientY，+y = -clientX） */
function toStagePoint(clientX: number, clientY: number, rotated: boolean): { x: number; y: number } {
  return rotated ? { x: clientY, y: -clientX } : { x: clientX, y: clientY };
}

export default function PlayPage() {
  const params = useParams<{ seriesId: string; ep: string }>();
  const router = useRouter();
  const toast = useToast();
  const { prefs, setPrefs } = useSession();
  const sid = routeId(params.seriesId);
  const routeEp = Math.max(1, Number(params.ep) || 1);
  const source = useSearchParams().get("source") ?? undefined;
  const seriesKey = seriesPrefKey(sid, source);
  const routeKey = `${seriesKey}:${routeEp}`;

  // 同剧切集原地切换集数并同步 history.replaceState，避免 Next.js 卸载重挂载带来的黑闪与 RSC 往返
  const [epOverride, setEpOverride] = useState<{ routeKey: string; ep: number } | null>(null);
  const cur = epOverride?.routeKey === routeKey ? epOverride.ep : routeEp;
  const epKey = `${seriesKey}:${cur}`;

  const pushTo = useCallback((p: string) => router.push(withSource(p, source)), [router, source]);

  const [detailState, setDetailState] = useState<{ key: string; data: SeriesDetail | null }>(() => {
    const cached = readDetailCache(seriesKey);
    return cached ? { key: seriesKey, data: cached } : { key: "", data: null };
  });
  const detail = detailState.key === seriesKey ? detailState.data : readDetailCache(seriesKey);

  const [linkState, setLinkState] = useState<EpLinkState>(() => emptyLinkState(epKey));
  const activeLink = linkState.key === epKey ? linkState : emptyLinkState(epKey);
  const { link, locked, failMsg, loading: linkLoading } = activeLink;

  const [playState, setPlayState] = useState<EpPlayState>(() => emptyPlayState(epKey));
  const activePlay = playState.key === epKey ? playState : emptyPlayState(epKey);
  const { started, playing, videoReady, soft, softFallbackUrl, softAttempt } = activePlay;

  // 当前集断点由 histRow（绑定 seriesKey 的本地缓存）+ 当前路由集渲染期派生（0003 审查 P1-8）

  const [fav, setFav] = useState(() => favCache.get(seriesKey) ?? false);
  const [speedState, setSpeedState] = useState<{ key: string; value: string }>(() => ({
    key: seriesKey,
    value: getSeriesPlayPref(seriesKey).speed ?? "1.0×",
  }));
  const speed = speedState.key === seriesKey ? speedState.value : (getSeriesPlayPref(seriesKey).speed ?? "1.0×");
  const updateSpeed = useCallback(
    (next: string) => {
      patchSeriesPlayPref(seriesKey, { speed: next });
      setSpeedState({ key: seriesKey, value: next });
    },
    [seriesKey],
  );

  const [qualityState, setQualityState] = useState<{ key: string; value: string | null }>(() => ({
    key: seriesKey,
    value: getSeriesPlayPref(seriesKey).quality ?? null,
  }));
  const qualityOverride =
    qualityState.key === seriesKey ? qualityState.value : (getSeriesPlayPref(seriesKey).quality ?? null);
  const quality = qualityOverride ?? prefs.defaultQuality ?? "auto";
  const updateQuality = useCallback(
    (next: string) => {
      patchSeriesPlayPref(seriesKey, { quality: next });
      setQualityState({ key: seriesKey, value: next });
    },
    [seriesKey],
  );

  const [landscapeState, setLandscapeState] = useState<{ key: string; value: boolean }>(() => ({
    key: seriesKey,
    value: getSeriesPlayPref(seriesKey).landscape ?? false,
  }));
  const manualLandscape =
    landscapeState.key === seriesKey ? landscapeState.value : (getSeriesPlayPref(seriesKey).landscape ?? false);
  const [autoLandscape, setAutoLandscape] = useState(false);
  const landscape = manualLandscape || autoLandscape;
  const orientationLockedRef = useRef(false);

  const [ui, setUi] = useState(true);
  const [uiPulse, setUiPulse] = useState(0);
  const [sheet, setSheet] = useState(false);
  const [moreSheet, setMoreSheet] = useState(false);
  const [castSheet, setCastSheet] = useState(false);
  const [cleanScreen, setCleanScreen] = useState(false);
  const [descExpanded, setDescExpanded] = useState<{ epKey: string; open: boolean } | null>(null);
  const [castSupport, setCastSupport] = useState<CastSupport>({ airplay: false, remotePlayback: false });
  const [castState, setCastState] = useState<CastConnectionState>("disconnected");
  const [castNotice, setCastNotice] = useState("");
  const [castPlaintextOverride, setCastPlaintextOverride] = useState<{ epKey: string; url: string } | null>(null);
  const [tvDevices, setTvDevices] = useState<TvDeviceSummary[]>([]);
  const [tvLoading, setTvLoading] = useState(false);
  const [activeTvId, setActiveTvId] = useState<string | null>(null);
  const [activeTvStatus, setActiveTvStatus] = useState<TvPlaybackStatus | null>(null);
  const [panelOpen, setPanelOpenState] = useState(() => lastPanelOpen);
  const setPanelOpen = useCallback((v: boolean | ((prev: boolean) => boolean)) => {
    setPanelOpenState((prev) => {
      const next = typeof v === "function" ? v(prev) : v;
      lastPanelOpen = next;
      return next;
    });
  }, []);
  // 音频偏好防抖持久化（400ms）：音量/静音改动后写服务端偏好，跨设备/会话恢复（/api/me/prefs 已支持 volume/muted）。
  // 只写本次会话真正赋值过的字段：避免把未调过音量的 prefs.volume 覆写成 undefined
  const audioPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistAudioPrefs = useCallback(() => {
    if (audioPersistTimerRef.current) clearTimeout(audioPersistTimerRef.current);
    audioPersistTimerRef.current = setTimeout(() => {
      audioPersistTimerRef.current = null;
      const patch = audioPrefsPatch();
      if (patch) setPrefs(patch);
    }, 400);
  }, [setPrefs]);
  // 用户在本次会话手动调过音量/静音后，不再被服务端偏好覆盖
  const audioTouchedRef = useRef(false);

  // 初始 muted：本次会话已显式设置过用会话值，否则用服务端偏好（避免首帧漏出声音）
  const [muted, setMutedState] = useState(() => (lastMutedTouched ? lastMuted : (prefs.muted ?? false)));
  // 只接受目标值（同步计算 next 后再 setState，updater 内不写副作用）；调用方用当前 muted 显式取反
  const setMuted = useCallback(
    (v: boolean) => {
      lastMuted = v;
      lastMutedTouched = true;
      setMutedState(v);
      audioTouchedRef.current = true;
      persistAudioPrefs();
    },
    [persistAudioPrefs],
  );
  const [volume, setVolumeState] = useState(() => lastVolume ?? prefs.volume ?? 1);
  const setVolume = useCallback(
    (next: number) => {
      lastVolume = next;
      setVolumeState(next);
      audioTouchedRef.current = true;
      persistAudioPrefs();
    },
    [persistAudioPrefs],
  );

  // 首次服务端偏好同步完成且用户本次会话未手动调过时，按偏好恢复一次（仅首集）。
  // setState 放在下一 tick 执行：避免 effect 内同步 setState（React 官方不建议的级联渲染）。
  useEffect(() => {
    const t = setTimeout(() => {
      if (audioTouchedRef.current) return;
      if (prefs.volume !== undefined && lastVolume === null) {
        lastVolume = prefs.volume;
        setVolumeState(prefs.volume);
      }
      if (prefs.muted !== undefined && !lastMutedTouched) {
        lastMuted = prefs.muted;
        setMutedState(prefs.muted);
      }
    }, 0);
    return () => clearTimeout(t);
  }, [prefs.volume, prefs.muted]);

  // 卸载时若有未落盘的偏好改动，立即同步一次并清空定时器
  useEffect(
    () => () => {
      if (audioPersistTimerRef.current) {
        clearTimeout(audioPersistTimerRef.current);
        audioPersistTimerRef.current = null;
        const patch = audioPrefsPatch();
        if (patch) setPrefs(patch);
      }
    },
    [setPrefs],
  );
  const [isFs, setIsFs] = useState(false);
  const [downloading, setDownloading] = useState(false);

  // 分段选集：手动切段仅覆盖当前集，切集后自动落回当前集所在段
  const [rangeOverride, setRangeOverride] = useState<{ epKey: string; idx: number } | null>(null);

  // 高频时钟（position/buffered/duration/scrubSec）走订阅式 store（0002 §2.1）：
  // timeupdate/软解 time 直接写 store，播放期间只有轻量进度组件随时间重渲染，顶层零重渲染。
  const clock = useMemo(() => createPlayClock(), []);

  // 顶层只订阅「是否正在拖拽」布尔：拖拽开始/结束各一次渲染（控制条显隐），不随秒级更新重渲染
  const scrubbing = useSyncExternalStore(
    clock.subscribe,
    () => clock.get().scrubSec !== null,
    () => false,
  );
  // 路由参数切集/换剧（未经 switchEpInPlace 的路径）时重置时钟，避免新集误跳上一集残留位置
  useEffect(() => {
    clock.set({ position: 0, buffered: 0, duration: 0, scrubSec: null });
  }, [epKey, clock]);

  // 轻量操作 HUD 与移动端三槽竖滑离散态（拖动帧位移走 GPU 合成层 ref，不触发 React 重渲染）
  const [hud, setHud] = useState<string | null>(null);
  const [hold2x, setHold2x] = useState(false);
  const [swipePhase, setSwipePhase] = useState<"idle" | "dragging" | "snapping" | "committing">("idle");
  const [boundaryEdge, setBoundaryEdge] = useState<null | "first" | "last">(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playpageRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const pvTopRef = useRef<HTMLDivElement | null>(null);
  const pvRailRef = useRef<HTMLDivElement | null>(null);
  const pvFootRef = useRef<HTMLDivElement | null>(null);
  const bigPlayRef = useRef<HTMLButtonElement | null>(null);
  const mediaRef = useRef<MediaControls | null>(null);
  const epGridRef = useRef<HTMLDivElement | null>(null);
  const curEpBtnRef = useRef<HTMLButtonElement | null>(null);
  const reportedRef = useRef(-1);
  const pendingSeekRef = useRef<{ epKey: string; pos: number } | null>(null);
  const hudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const desiredPlayRef = useRef<{ key: string; want: boolean; ts: number }>({ key: "", want: false, ts: 0 });
  const appliedVideoRef = useRef<{ epKey: string; src: string }>({ epKey: "", src: "" });
  const videoUnlockedRef = useRef(false);
  const unlockingVideoRef = useRef(false);
  const suppressPauseUntilRef = useRef(0);
  const pendingTouchUnlockRef = useRef(false);
  const audioStateRef = useRef({ muted, volume, speed });
  const suppressBigPlayUntilRef = useRef(0);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleRef = useRef<{
    mode: "idle" | "snapping" | "committing";
    targetEp: number | null;
    timer: ReturnType<typeof setTimeout> | null;
    onEnd: ((ev: TransitionEvent) => void) | null;
  }>({ mode: "idle", targetEp: null, timer: null, onEnd: null });
  const gestureRef = useRef<{
    active: boolean;
    pointerId: number;
    captured: boolean;
    rotated: boolean;
    x0: number;
    y0: number;
    lockY: number;
    baseOffsetY: number;
    lastOffsetY: number;
    startPos: number;
    mode: "idle" | "hold" | "seek" | "swipe";
    seekTarget: number;
    samples: VelocitySample[];
    prefetchedDir: -1 | 0 | 1;
  }>({
    active: false,
    pointerId: -1,
    captured: false,
    rotated: false,
    x0: 0,
    y0: 0,
    lockY: 0,
    baseOffsetY: 0,
    lastOffsetY: 0,
    startPos: 0,
    mode: "idle",
    seekTarget: 0,
    samples: [],
    prefetchedDir: 0,
  });
  const desktopClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastRetryAtRef = useRef(0);

  const patchLink = useCallback(
    (patch: Partial<Omit<EpLinkState, "key">>) => {
      setLinkState((prev) => ({ ...(prev.key === epKey ? prev : emptyLinkState(epKey)), ...patch, key: epKey }));
    },
    [epKey],
  );

  const patchPlay = useCallback(
    (patch: Partial<Omit<EpPlayState, "key">> | ((curState: EpPlayState) => Partial<Omit<EpPlayState, "key">>)) => {
      setPlayState((prev) => {
        const base = prev.key === epKey ? prev : emptyPlayState(epKey);
        const next = typeof patch === "function" ? patch(base) : patch;
        return { ...base, ...next, key: epKey };
      });
    },
    [epKey],
  );

  const flashHud = useCallback((text: string, ms = 1100) => {
    setHud(text);
    if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
    hudTimerRef.current = setTimeout(() => setHud(null), ms);
  }, []);

  /** 清掉待执行的桌面单击播停定时器（双击、切集、快捷键播停等场景） */
  const clearDesktopClickTimer = useCallback(() => {
    if (desktopClickTimerRef.current) {
      clearTimeout(desktopClickTimerRef.current);
      desktopClickTimerRef.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
      if (desktopClickTimerRef.current) clearTimeout(desktopClickTimerRef.current);
      if (settleRef.current.timer) clearTimeout(settleRef.current.timer);
      if (settleRef.current.onEnd && trackRef.current) {
        trackRef.current.removeEventListener("transitionend", settleRef.current.onEnd);
      }
    },
    [],
  );

  /** 与 CSS `@container site (min-width: 761px)` 100% 一致的窄屏判定 */
  const isNarrow = useCallback((): boolean => {
    const vp = stageRef.current?.closest(".vp");
    if (vp) return vp.getBoundingClientRect().width < 761;
    return typeof window !== "undefined" ? window.innerWidth < 761 : true;
  }, []);

  /** 与 CSS `@container bodyplay (orientation: portrait) and (max-width: 760px)` 一致的旋转态判定 */
  const isStageRotated = useCallback((): boolean => {
    if (!landscape) return false;
    const body = stageRef.current?.closest(".bodyplay") as HTMLElement | null;
    if (!body) return false;
    return body.clientWidth <= 760 && body.clientWidth < body.clientHeight;
  }, [landscape]);

  const wakeUi = useCallback(() => {
    setUi(true);
    setUiPulse((n) => n + 1);
  }, []);

  const [nativeHevc] = useState(() => typeof document === "undefined" || canPlayHevc(document.createElement("video")));
  const hasExplicitCastOverride = castPlaintextOverride?.epKey === epKey && Boolean(castPlaintextOverride.url);
  // 解密/取流：明文直接用直链，加密流在 started 后由浏览器本机解密（已选明文投屏流时跳过解密与软解）
  const play = usePlaySource(link, started && !hasExplicitCastOverride);
  const rawUseSoft = pickDecoder(link?.codec, nativeHevc) === "soft" || Boolean(play.src && softFallbackUrl === play.src);
  const castTarget = useMemo(
    () => resolveCastTarget(link, rawUseSoft, typeof window !== "undefined" ? window.location.origin : undefined),
    [link, rawUseSoft],
  );
  const autoCastFallbackUrl =
    castState === "connected" && castTarget.kind === "plaintext-fallback" ? castTarget.url : "";
  const castOverrideUrl =
    (castPlaintextOverride?.epKey === epKey ? castPlaintextOverride.url : "") || autoCastFallbackUrl;
  const useSoft = castOverrideUrl ? false : rawUseSoft;
  const activePlaySrc = castOverrideUrl || play.src;
  const softFailed = !castOverrideUrl && soft === "failed";

  const episodes = useMemo(() => detail?.episodes ?? [], [detail]);
  const total = detail?.summary.totalEps ?? 0;
  const updatedEps = detail?.summary.updatedEps ?? 0;
  const isLockedEp = detail ? detail.summary.status === "serial" && cur > updatedEps : false;

  // 选集区间分段（超过 50 集自动分段）
  const ranges = useMemo(() => {
    const count = episodes.length || total;
    if (count <= RANGE_SIZE) return [{ start: 1, end: Math.max(count, 1) }];
    const out: { start: number; end: number }[] = [];
    for (let s = 1; s <= count; s += RANGE_SIZE) {
      out.push({ start: s, end: Math.min(count, s + RANGE_SIZE - 1) });
    }
    return out;
  }, [episodes.length, total]);

  const defaultRangeIdx = Math.max(0, Math.min(ranges.length - 1, Math.floor((cur - 1) / RANGE_SIZE)));
  const rangeIdx = rangeOverride?.epKey === epKey ? rangeOverride.idx : defaultRangeIdx;
  const activeRange = ranges[rangeIdx] ?? { start: 1, end: RANGE_SIZE };
  const visibleEpisodes = useMemo(
    () => episodes.filter((e) => e.ep >= activeRange.start && e.ep <= activeRange.end),
    [episodes, activeRange.start, activeRange.end],
  );

  // 切换剧集时加载详情与收藏态（同时写入内存缓存，同剧重入零黑闪）；收藏走单剧精准查询（0003 §2.1）
  useEffect(() => {
    let cancelled = false;
    api
      .get<SeriesDetail>(withSource(`/api/series/${sid}`, source))
      .then((d) => {
        writeDetailCache(seriesKey, d);
        if (!cancelled) setDetailState({ key: seriesKey, data: d });
      })
      .catch(() => {});
    api
      .get<{ items: { seriesId: string }[]; favorited?: boolean }>(
        `/api/favorites?seriesId=${encodeURIComponent(sid)}&source=${encodeURIComponent(source ?? "hongguo")}`,
      )
      .then((f) => {
        const isFav = f.favorited ?? f.items.some((x) => x.seriesId === sid);
        favCache.set(seriesKey, isFav);
        if (!cancelled) setFav(isFav);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sid, source, seriesKey]);

  // 断点记录的本地缓存（按剧一条，绑定 seriesKey）；换剧时拉一次单条（0003 §2.1），
  // 同剧切集不重复请求；seriesKey 不匹配（换剧新数据未返回前）一律视为无断点，防跨剧污染
  const [histRow, setHistRow] = useState<{ seriesKey: string; lastEp: number; positionSec: number; durationSec?: number } | null>(null);
  const latestReportedHistRef = useRef<{ seriesKey: string; lastEp: number; positionSec: number; durationSec: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .get<{ items: { seriesId: string; source: string; lastEp: number; positionSec: number; durationSec?: number }[] }>(
        `/api/history?seriesId=${encodeURIComponent(sid)}&source=${encodeURIComponent(source ?? "hongguo")}`,
      )
      .then((h) => {
        if (cancelled) return;
        const row = h.items[0] ?? null;
        setHistRow(row ? { seriesKey, lastEp: row.lastEp, positionSec: row.positionSec, durationSec: row.durationSec } : null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sid, source, seriesKey]);

  // 断点派生（纯渲染期计算，无 effect 同步）：仅同剧且路由集 == lastEp 才有断点，其余从头；
  // resumeRow 来自最新渲染，无陈旧闭包问题（0003 审查 P1-8）
  const resumeRow = histRow && histRow.seriesKey === seriesKey ? histRow : null;
  const resume = useMemo(
    () =>
      resumeRow && resumeRow.lastEp === cur && resumeRow.positionSec > 0
        ? { key: epKey, pos: resumeRow.positionSec, dur: resumeRow.durationSec ?? 0 }
        : { key: epKey, pos: 0, dur: 0 },
    [resumeRow, cur, epKey],
  );

  const fetchLink = useCallback(
    async (q: string, opts?: { bypassCache?: boolean; forceStart?: boolean }) => {
      const cacheKey = `${epKey}:${q}`;
      const cached = opts?.bypassCache ? null : readPreload(cacheKey);
      if (cached) {
        patchLink({ link: cached, locked: false, failMsg: "", loading: false });
        if (opts?.forceStart || autoStartNextEp || shouldAutoPlayOnEnter()) {
          autoStartNextEp = false;
          desiredPlayRef.current = { key: epKey, want: true, ts: Date.now() };
          patchPlay({ started: true, playing: true });
        }
        return;
      }
      patchLink({ loading: true, failMsg: "" });
      try {
        const r = await requestPlayLink(cacheKey, sid, cur, q, source, Boolean(opts?.bypassCache), nativeHevc);
        if (r.unplayable) {
          patchLink({
            link: null,
            locked: true,
            failMsg: r.unplayableReason ?? (r as { reason?: string }).reason ?? "该集无法在浏览器播放",
            loading: false,
          });
          return;
        }
        writePreload(cacheKey, r);
        patchLink({ link: r, locked: false, failMsg: "", loading: false });
        if (opts?.forceStart || autoStartNextEp || shouldAutoPlayOnEnter()) {
          autoStartNextEp = false;
          desiredPlayRef.current = { key: epKey, want: true, ts: Date.now() };
          patchPlay({ started: true, playing: true });
        }
      } catch (e) {
        patchLink({
          link: null,
          locked: true,
          failMsg: e instanceof Error ? e.message : "取链失败",
          loading: false,
        });
      }
    },
    [epKey, sid, cur, source, nativeHevc, patchLink, patchPlay],
  );

  // 切集/切清晰度后触发取链；冷进入不等 detail（与详情请求并行发出，0003 §2.1），
  // 待 detail 回来若发现是锁定集，isLockedEp 分支直接覆盖为锁定态展示
  useEffect(() => {
    if (isLockedEp) return;
    let cancelled = false;
    const cacheKey = `${epKey}:${quality}`;
    const cached = readPreload(cacheKey);
    const applyResult = (r: PlayLinkResponse) => {
      if (cancelled) return;
      if (r.unplayable) {
        patchLink({
          link: null,
          locked: true,
          failMsg: r.unplayableReason ?? (r as { reason?: string }).reason ?? "该集无法在浏览器播放",
          loading: false,
        });
        return;
      }
      writePreload(cacheKey, r);
      patchLink({ link: r, locked: false, failMsg: "", loading: false });
      if (autoStartNextEp || shouldAutoPlayOnEnter()) {
        autoStartNextEp = false;
        desiredPlayRef.current = { key: epKey, want: true, ts: Date.now() };
        patchPlay({ started: true, playing: true });
      }
    };
    if (cached) {
      queueMicrotask(() => applyResult(cached));
      return () => {
        cancelled = true;
      };
    }
    requestPlayLink(cacheKey, sid, cur, quality, source, false, nativeHevc)
      .then(applyResult)
      .catch((e) => {
        if (cancelled) return;
        patchLink({
          link: null,
          locked: true,
          failMsg: e instanceof Error ? e.message : "取链失败",
          loading: false,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [isLockedEp, epKey, sid, cur, source, quality, nativeHevc, patchLink, patchPlay]);

  const prevPlayable = useCallback(
    (from: number): number | null => {
      for (let e = from - 1; e >= 1; e--) {
        const ep = episodes.find((x) => x.ep === e);
        if (!ep || !ep.locked) return e;
      }
      return null;
    },
    [episodes],
  );

  const nextPlayable = useCallback(
    (from: number): number | null => {
      for (let e = from + 1; e <= total; e++) {
        const ep = episodes.find((x) => x.ep === e);
        if (ep && !ep.locked) return e;
      }
      return null;
    },
    [episodes, total],
  );

  const prevEp = prevPlayable(cur);
  const nextEp = nextPlayable(cur);

  // 预取完成计数：prefetchEp 每成功写入一条预热直链就 +1，让预解密 effect 重新评估
  //（慢取链超过 1500ms 时首次定时读不到直链会被跳过，靠本计数补触发，0003 审查 P2-9）
  const [preloadTick, setPreloadTick] = useState(0);

  const prefetchEp = useCallback(
    (targetEp: number | null) => {
      if (!targetEp || !detail) return;
      const cacheKey = `${seriesKey}:${targetEp}:${quality}`;
      if (readPreload(cacheKey) || linkInFlight.has(cacheKey)) return;
      requestPlayLink(cacheKey, sid, targetEp, quality, source, false, nativeHevc)
        .then((r) => {
          if (!r.unplayable && r.url) {
            writePreload(cacheKey, r);
            // 通知预解密 effect 重新评估（慢取链完成补触发，0003 审查 P2-9）
            setPreloadTick((n) => n + 1);
          }
        })
        .catch(() => {});
    },
    [detail, seriesKey, sid, source, quality, nativeHevc],
  );

  // 预热下一集（当前集起播就绪后再预取，避免与当前集取链并发或在失败时雪上加霜）
  useEffect(() => {
    if (locked || isLockedEp || !detail || !nextEp || !link || !videoReady) return;
    prefetchEp(nextEp);
  }, [locked, isLockedEp, detail, nextEp, link, videoReady, prefetchEp]);

  // 加密流下一集后台预解密（0003 §2.3）：当前集起播稳定后延迟 1.5s 触发（不抢首帧带宽），
  // 预取预热直链对应的加密流并解密进单槽缓存；usePlaySource 优先命中，上滑/切集瞬间起播
  useEffect(() => {
    if (!playing || !videoReady || !nextEp) return;
    const t = setTimeout(() => {
      const nextLink = readPreload(`${seriesKey}:${nextEp}:${quality}`);
      const nextKey = nextLink?.key ? keyFromHex(nextLink.key) : null;
      if (!nextLink?.encrypted || !nextKey) return;
      if (peekPredecrypted(nextLink.url)) return;
      startPredecrypt(nextLink.url, nextKey, (url, key, signal) =>
        fetchEncryptedMedia(url, key, { signal, backupUrl: nextLink.backupUrl }),
      );
    }, 1500);
    return () => clearTimeout(t);
  }, [playing, videoReady, nextEp, seriesKey, quality, preloadTick]);

  // 离开播放页：清预解密槽（立即 revoke Blob URL + 中止进行中的预取），防泄漏与误 revoke
  useEffect(() => () => discardPredecrypted(), []);

  // 全屏状态同步（含移动端清屏全屏退出与自动横屏复位）
  useEffect(() => {
    const onFs = () => {
      const active = Boolean(document.fullscreenElement);
      setIsFs(active);
      if (!active) {
        setCleanScreen(false);
        setAutoLandscape(false);
        if (orientationLockedRef.current) {
          orientationLockedRef.current = false;
          unlockScreenOrientation();
        }
      }
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => {
      document.removeEventListener("fullscreenchange", onFs);
      if (orientationLockedRef.current) {
        orientationLockedRef.current = false;
        unlockScreenOrientation();
      }
    };
  }, []);

  // 投屏能力探测与无线投屏连接态订阅
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const t = setTimeout(() => {
      setCastSupport(detectCastSupport(video));
    }, 0);
    const unsub = subscribeCastState(video, (st) => setCastState(st));
    return () => {
      clearTimeout(t);
      unsub();
    };
  }, []);

  // 云端电视遥控实时状态订阅（SSE + 3s 轮询兜底）
  useEffect(() => {
    if (!activeTvId) return;
    let cancelled = false;
    let es: EventSource | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const startPoll = () => {
      if (pollTimer) return;
      pollTimer = setInterval(() => {
        if (cancelled) return;
        api
          .get<{ device: TvDeviceSummary }>(`/api/tv/devices/${encodeURIComponent(activeTvId)}`)
          .then((res) => {
            if (!cancelled) setActiveTvStatus(res.device.status);
          })
          .catch(() => {
            if (cancelled) return;
            setActiveTvId(null);
            setActiveTvStatus(null);
            toast("电视端已断开连接");
          });
      }, 3000);
    };

    const stopPoll = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    if (typeof EventSource !== "undefined") {
      es = new EventSource(`/api/tv/devices/${encodeURIComponent(activeTvId)}/stream?role=remote`);
      es.addEventListener("status", (ev) => {
        if (cancelled) return;
        stopPoll();
        try {
          const st = JSON.parse((ev as MessageEvent).data) as TvPlaybackStatus | null;
          setActiveTvStatus(st);
        } catch {
          /* ignore */
        }
      });
      es.onerror = () => {
        if (!cancelled) startPoll();
      };
    } else {
      startPoll();
    }

    return () => {
      cancelled = true;
      stopPoll();
      es?.close();
    };
  }, [activeTvId, toast]);

  /** 立即上报当前集进度（切集前主动触发，避免最后几秒进度因切换漏报）；
   *  keepalive=true 用于 pagehide/切后台：页面关闭后请求仍会发出，不丢报 */
  const reportProgressNow = useCallback((opts?: { keepalive?: boolean }) => {
    if (!detail || locked || isLockedEp) return;
    const media = mediaRef.current;
    if (!media || !(media.duration > 0)) return;
    const pos = Math.floor(media.currentTime);
    const dur = Math.floor(media.duration);
    if (reportedRef.current === pos) return;
    reportedRef.current = pos;
    // 写入 ref（播放同集期间零顶层重渲染），在切集前再同步给 histRow state
    latestReportedHistRef.current = { seriesKey, lastEp: cur, positionSec: pos, durationSec: dur };
    api
      .post(
        "/api/history/progress",
        {
          seriesId: sid,
          source: detail.summary.source,
          title: detail.summary.title,
          cover: detail.summary.cover,
          ep: cur,
          totalEps: total,
          updatedEps,
          positionSec: pos,
          durationSec: dur,
        },
        { keepalive: opts?.keepalive },
      )
      .catch(() => {});
  }, [detail, locked, isLockedEp, sid, cur, total, updatedEps, seriesKey]);

  /**
   * 在用户手势同步调用栈内解锁常驻 <video> 的自动播放权限（兼容 iOS Safari / Android Chrome）。
   * 上下滑切集（尤其是原本处于暂停或未播过状态直接滑动时）会在过渡动画 + 取链/解密完成后异步起播，
   * 只有复用同一个已解锁的 <video> 实例，浏览器才不会在异步起播时以 NotAllowedError 拦截。
   */
  const unlockVideoForAutoplay = useCallback(() => {
    const video = videoRef.current;
    if (!video || videoUnlockedRef.current) return;
    unlockingVideoRef.current = true;
    suppressPauseUntilRef.current = Date.now() + 500;
    const hasMedia = Boolean(video.getAttribute("src") || video.srcObject);
    const prevMuted = video.muted;
    if (hasMedia) {
      // 暂停态已有旧集源时临时静音试探，避免切集过渡期漏出旧集声音
      video.muted = true;
    }
    let playPromise: Promise<void> | undefined;
    try {
      playPromise = video.play();
    } catch {
      // 无源时部分浏览器可能同步抛错，忽略
    }
    if (!hasMedia) {
      playPromise?.catch(() => {});
      try {
        video.load();
      } catch {
        // ignore
      }
      unlockingVideoRef.current = false;
      return;
    }
    if (playPromise && typeof playPromise.then === "function") {
      playPromise
        .then(() => {
          videoUnlockedRef.current = true;
          if (unlockingVideoRef.current) {
            video.pause();
            video.muted = prevMuted;
            unlockingVideoRef.current = false;
          }
        })
        .catch(() => {
          if (unlockingVideoRef.current) {
            video.muted = prevMuted;
            unlockingVideoRef.current = false;
          }
        });
    } else {
      video.pause();
      video.muted = prevMuted;
      videoUnlockedRef.current = true;
      unlockingVideoRef.current = false;
    }
  }, []);

  /** 同剧原地无缝切集：同步更新集数、URL（replaceState）、预热直链与起播态，零黑闪、零 RSC 往返 */
  const switchEpInPlace = useCallback(
    (n: number) => {
      // 切集会重建播放态：挂起的桌面单击播停不再适用，直接丢弃
      clearDesktopClickTimer();
      reportProgressNow();
      if (latestReportedHistRef.current?.seriesKey === seriesKey) {
        setHistRow(latestReportedHistRef.current);
      }
      unlockVideoForAutoplay();
      const targetEpKey = `${seriesKey}:${n}`;
      const targetUrl = withSource(`/play/${sid}/${n}`, source);
      if (typeof window !== "undefined") {
        window.history.replaceState(null, "", targetUrl);
      }
      const cached = readPreload(`${targetEpKey}:${quality}`);
      autoStartNextEp = true;
      desiredPlayRef.current = { key: targetEpKey, want: true, ts: Date.now() };
      if (cached) {
        setLinkState({ key: targetEpKey, link: cached, locked: false, failMsg: "", loading: false });
      } else {
        setLinkState(emptyLinkState(targetEpKey));
      }
      setPlayState({ ...emptyPlayState(targetEpKey), started: true, playing: true });
      setEpOverride({ routeKey, ep: n });
      setSheet(false);
      setMoreSheet(false);
      setCastSheet(false);
      setCastNotice("");
      // 切集重置高频时钟：位置/缓冲/时长随新集重新就绪
      clock.set({ position: 0, buffered: 0, duration: 0, scrubSec: null });
      wakeUi();
    },
    [reportProgressNow, unlockVideoForAutoplay, seriesKey, sid, source, quality, routeKey, wakeUi, clearDesktopClickTimer, clock],
  );

  const jump = useCallback(
    (n: number | null) => {
      if (n === null || n < 1) {
        toast("已经是第一集");
        return;
      }
      if (total && n > total) {
        toast("已经是最后一集");
        return;
      }
      if (detail && detail.summary.status === "serial" && n > updatedEps) {
        toast(`第 ${updatedEps + 1} 集起还未更新`);
        return;
      }
      if (n === cur) return;
      switchEpInPlace(n);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [total, detail, updatedEps, cur, switchEpInPlace],
  );

  const goBack = useCallback(() => {
    // 站内进入且历史栈有前页：真实返回来源页（design.md §4.4，兑现记录站内来源路径）
    if (hasVisitedNonPlayRoute() && typeof window !== "undefined" && window.history.length > 1) {
      router.back();
      return;
    }
    // 直达 URL（新标签页/刷新后）：回到最近一次非播放页路径。
    // last 已含完整原始查询串（可能带 ?source= 或 ?q=），必须原样跳转，
    // 禁止再经 pushTo 拼当前剧的 ?source= 污染来源页路由
    const last = readLastNonPlayPath();
    if (
      last.startsWith("/") &&
      !last.startsWith("//") &&
      !last.startsWith("/play") &&
      !last.startsWith("/login")
    ) {
      router.push(last);
      return;
    }
    pushTo(`/series/${sid}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sid, source]);

  // 时长已知：记录时长、跳到断点、应用音量与倍速
  const mediaReady = useCallback(
    (media: MediaControls | null) => {
      if (!media) return;
      const dur = media.duration || 0;
      // 时长写入时钟 store（metadata 就绪时低频一次），位置读取走 store 快照
      clock.set({ duration: dur });
      const pending = pendingSeekRef.current?.epKey === epKey ? pendingSeekRef.current.pos : 0;
      if (pending > 0) pendingSeekRef.current = null;
      const curPos = pending > 0 ? pending : clock.get().position;
      const targetPos = curPos > 0 ? curPos : resume.pos > 5 && (!dur || resume.pos < dur - 3) ? resume.pos : 0;
      if (targetPos > 0) {
        media.currentTime = targetPos;
        clock.set({ position: targetPos });
      }
      media.volume = muted ? 0 : volume;
      media.playbackRate = parseFloat(speed);
    },
    [clock, epKey, resume.pos, muted, volume, speed],
  );

  // 自动连播（常驻开启）
  const onEnded = useCallback(() => {
    patchPlay({ playing: false });
    if (nextEp) {
      switchEpInPlace(nextEp);
    } else {
      toast("已经是最后一集");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextEp, switchEpInPlace, patchPlay]);

  const onNativeError = useCallback(() => {
    if (link?.codec === "hevc" && !useSoft && play.src) {
      patchPlay({ softFallbackUrl: play.src });
      return;
    }
    patchLink({
      failMsg: link?.codec === "hevc" ? "HEVC 解码失败（浏览器不支持，软解也不可用）" : "播放失败，可重试取链或降低清晰度",
    });
  }, [link?.codec, useSoft, play.src, patchPlay, patchLink]);

  // 媒体事件同步 UI 播放态（不反向调用 play/pause，且过滤刚下发指令 300ms 内的过期相反回调）
  const syncMediaPlaying = useCallback(
    (isPlaying: boolean, markReady = false) => {
      const intent = desiredPlayRef.current;
      if (intent.key === epKey && intent.want !== isPlaying && Date.now() - intent.ts < 300) {
        return;
      }
      desiredPlayRef.current = { key: epKey, want: isPlaying, ts: intent.ts };
      patchPlay(markReady ? { playing: isPlaying, videoReady: true } : { playing: isPlaying });
    },
    [epKey, patchPlay],
  );

  const latest = useRef({ mediaReady, onEnded, syncMediaPlaying });
  useEffect(() => {
    latest.current = { mediaReady, onEnded, syncMediaPlaying };
    audioStateRef.current = { muted, volume, speed };
  }, [mediaReady, onEnded, syncMediaPlaying, muted, volume, speed]);

  const nativeVideoSrc = !useSoft && !isLockedEp && !locked && started && activePlaySrc ? activePlaySrc : "";

  const attemptNativePlay = useCallback(
    (video: HTMLVideoElement, targetEpKey: string) => {
      const intent = desiredPlayRef.current;
      if (intent.key !== targetEpKey || !intent.want) return;
      if (appliedVideoRef.current.epKey !== targetEpKey || !appliedVideoRef.current.src) return;
      unlockingVideoRef.current = false;
      const { muted: m, volume: v, speed: sp } = audioStateRef.current;
      video.muted = m;
      video.volume = m ? 0 : v;
      video.playbackRate = parseFloat(sp);
      const p = video.play();
      if (!p || typeof p.then !== "function") return;
      p.then(() => {
        videoUnlockedRef.current = true;
      }).catch((err: unknown) => {
        // 切集/重新 load 引发的 AbortError 属于正常打断，不抹掉期望播放态
        if (err && typeof err === "object" && (err as { name?: string }).name === "AbortError") return;
        if (desiredPlayRef.current.key !== targetEpKey || !desiredPlayRef.current.want) return;
        if (appliedVideoRef.current.epKey !== targetEpKey) return;
        desiredPlayRef.current.want = false;
        patchPlay({ playing: false });
        setUi(true);
      });
    },
    [patchPlay],
  );

  // 原生 <video> 常驻复用与切源起播（同剧切集绝不销毁重建 DOM，保留移动端手势解锁态）
  useEffect(() => {
    const video = videoRef.current;
    if (!video || useSoft) return;
    mediaRef.current = video;

    if (!nativeVideoSrc) {
      if (appliedVideoRef.current.src) {
        suppressPauseUntilRef.current = Date.now() + 450;
        appliedVideoRef.current = { epKey, src: "" };
        video.pause();
        video.removeAttribute("src");
        try {
          video.load();
        } catch {
          // ignore
        }
      }
      return;
    }

    const prev = appliedVideoRef.current;
    const needLoad = prev.epKey !== epKey || prev.src !== nativeVideoSrc;
    if (needLoad) {
      unlockingVideoRef.current = false;
      suppressPauseUntilRef.current = Date.now() + 500;
      if (video.srcObject) video.srcObject = null;
      appliedVideoRef.current = { epKey, src: nativeVideoSrc };
      video.src = nativeVideoSrc;
      const { muted: m, volume: v, speed: sp } = audioStateRef.current;
      video.muted = m;
      video.volume = m ? 0 : v;
      video.playbackRate = parseFloat(sp);
      try {
        video.load();
      } catch {
        // ignore
      }
      if (desiredPlayRef.current.key === epKey && desiredPlayRef.current.want) {
        desiredPlayRef.current.ts = Date.now();
      }
    }

    if (desiredPlayRef.current.key === epKey && desiredPlayRef.current.want) {
      attemptNativePlay(video, epKey);
    }
  }, [epKey, useSoft, nativeVideoSrc, attemptNativePlay]);

  // 软解控制面就绪时按期望态起播一次
  useEffect(() => {
    if (!useSoft || soft !== "active") return;
    const media = mediaRef.current;
    if (!media || !play.src || !started) return;
    const intent = desiredPlayRef.current;
    if (intent.key === epKey && intent.want) {
      media.play().catch(() => {
        if (desiredPlayRef.current.key === epKey) desiredPlayRef.current.want = false;
        patchPlay({ playing: false });
        setUi(true);
      });
    }
  }, [epKey, play.src, started, useSoft, soft, patchPlay]);

  // 软解（行为规格 §14）
  useEffect(() => {
    if (!useSoft || !play.src || !started) return;
    const video = videoRef.current;
    if (!video) return;
    unlockingVideoRef.current = false;
    if (appliedVideoRef.current.src) {
      suppressPauseUntilRef.current = Date.now() + 450;
      appliedVideoRef.current = { epKey, src: "" };
      video.pause();
      video.removeAttribute("src");
    }
    let disposed = false;
    const controller = new AbortController();
    let engine: MediaControls | null = null;
    patchPlay({ soft: "loading" });
    (async () => {
      try {
        const file: Blob =
          play.file ??
          (await fetch(play.src, {
            signal: controller.signal,
            referrerPolicy: "no-referrer",
            credentials: "omit",
          }).then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return response.blob();
          }));
        if (disposed) return;
        const controls = await startSoftPlayer({
          video,
          file,
          wasmBaseUrl: `${window.location.origin}/software/avplayer`,
          signal: controller.signal,
          events: {
            ready: (media) => {
              if (disposed) return;
              latest.current.mediaReady(media);
            },
            time: (seconds) => {
              if (disposed) return;
              clock.set({ position: seconds });
            },
            play: () => {
              if (disposed) return;
              latest.current.syncMediaPlaying(true, true);
            },
            pause: () => {
              if (disposed) return;
              latest.current.syncMediaPlaying(false);
            },
            end: () => {
              if (disposed) return;
              latest.current.onEnded();
            },
            error: (message) => {
              if (disposed) return;
              patchPlay({ soft: "failed" });
              patchLink({ failMsg: `解码失败：${message}` });
            },
          },
        });
        if (disposed) {
          controls.destroy?.();
          return;
        }
        engine = controls;
        mediaRef.current = controls;
        patchPlay({ soft: "active", videoReady: true });
      } catch (error) {
        if (disposed) return;
        console.error("[play] 软解启动失败", error);
        patchPlay({ soft: "failed" });
        patchLink({ failMsg: `软解启动失败：${error instanceof Error ? error.message : String(error)}` });
      }
    })();
    return () => {
      disposed = true;
      controller.abort();
      if (mediaRef.current === engine) mediaRef.current = null;
      engine?.destroy?.();
    };
  }, [epKey, useSoft, play.src, play.file, started, softAttempt, patchPlay, patchLink, clock]);

  // 音量与静音同步（含 epKey：即使相邻集复用同一媒体 URL，重建的 <video> 也能立即同步）
  useEffect(() => {
    const media = mediaRef.current;
    if (media) media.volume = muted ? 0 : volume;
  }, [epKey, muted, volume, play.src, soft]);

  // 倍速应用
  useEffect(() => {
    const media = mediaRef.current;
    if (media && !hold2x) media.playbackRate = parseFloat(speed);
  }, [epKey, speed, play.src, soft, hold2x]);

  // 进度上报（5 秒间隔 + pagehide/切后台 keepalive 补报，防关闭页面丢报）
  useEffect(() => {
    if (!detail || locked || isLockedEp) return;
    reportedRef.current = -1;
    const t = setInterval(reportProgressNow, 5000);
    const onHidden = () => {
      if (document.visibilityState === "hidden") reportProgressNow({ keepalive: true });
    };
    const onHide = () => reportProgressNow({ keepalive: true });
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      clearInterval(t);
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onHidden);
      reportProgressNow();
    };
  }, [detail, locked, isLockedEp, reportProgressNow]);

  const setPlayIntent = useCallback(
    (next: boolean) => {
      // 播停意图明确后，挂起的桌面单击播停已无意义（快捷键/控制条按钮等入口）
      clearDesktopClickTimer();
      if (locked || isLockedEp) return;
      if (next) {
        desiredPlayRef.current = { key: epKey, want: true, ts: Date.now() };
      } else {
        suppressPauseUntilRef.current = 0;
        desiredPlayRef.current = { key: epKey, want: false, ts: Date.now() };
      }
      patchPlay({ started: true, playing: next });
      wakeUi();
      const media = mediaRef.current;
      if (!media || !activePlaySrc) {
        if (next) unlockVideoForAutoplay();
        return;
      }
      if (useSoft && soft !== "active") {
        if (next) unlockVideoForAutoplay();
        return;
      }
      if (next) {
        if (!useSoft && videoRef.current) {
          attemptNativePlay(videoRef.current, epKey);
        } else {
          media.play().catch(() => {
            if (desiredPlayRef.current.key === epKey) desiredPlayRef.current.want = false;
            patchPlay({ playing: false });
            setUi(true);
          });
        }
      } else {
        media.pause();
      }
    },
    [locked, isLockedEp, epKey, activePlaySrc, useSoft, soft, patchPlay, wakeUi, unlockVideoForAutoplay, attemptNativePlay, clearDesktopClickTimer],
  );

  const togglePlay = useCallback(() => {
    setPlayIntent(!playing);
  }, [playing, setPlayIntent]);

  // Media Session（design.md §5.6）：锁屏/控制中心元信息与播控（耳麦、系统媒体键）
  useEffect(() => {
    if (typeof window === "undefined" || !("mediaSession" in navigator) || !detail) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: `${detail.summary.title} · 第 ${cur} 集`,
        artist: detail.summary.tags.join(" · ") || "MingDrama",
        album: detail.summary.title,
        artwork: detail.summary.cover ? [{ src: detail.summary.cover }] : [],
      });
    } catch {
      /* 浏览器不支持 MediaMetadata 时忽略 */
    }
  }, [detail, cur]);

  // 组件卸载：清掉本页写入的锁屏元信息与播放态，避免残留到其他页面
  useEffect(
    () => () => {
      if (typeof window === "undefined" || !("mediaSession" in navigator)) return;
      try {
        navigator.mediaSession.metadata = null;
        navigator.mediaSession.playbackState = "none";
      } catch {
        /* ignore */
      }
    },
    [],
  );

  useEffect(() => {
    if (typeof window === "undefined" || !("mediaSession" in navigator)) return;
    navigator.mediaSession.playbackState = playing ? "playing" : started ? "paused" : "none";
  }, [playing, started]);

  useEffect(() => {
    if (typeof window === "undefined" || !("mediaSession" in navigator)) return;
    const seekBy = (offset: number) => {
      const media = mediaRef.current;
      if (!media || !(media.duration > 0)) return;
      const t = Math.max(0, Math.min(media.duration, media.currentTime + offset));
      media.currentTime = t;
      clock.set({ position: t });
    };
    const handlers: [MediaSessionAction, MediaSessionActionHandler | null][] = [
      ["play", () => setPlayIntent(true)],
      ["pause", () => setPlayIntent(false)],
      ["previoustrack", prevEp ? () => jump(prevEp) : null],
      ["nexttrack", nextEp ? () => jump(nextEp) : null],
      ["seekbackward", (d) => seekBy(-(d?.seekOffset ?? 5))],
      ["seekforward", (d) => seekBy(d?.seekOffset ?? 5)],
      [
        "seekto",
        (d) => {
          if (typeof d?.seekTime !== "number") return;
          const media = mediaRef.current;
          if (!media || !(media.duration > 0)) return;
          const t = Math.max(0, Math.min(media.duration, d.seekTime));
          media.currentTime = t;
          clock.set({ position: t });
        },
      ],
    ];
    for (const [action, handler] of handlers) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        /* 该动作不受支持时忽略 */
      }
    }
    return () => {
      for (const [action] of handlers) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch {
          /* ignore */
        }
      }
    };
  }, [prevEp, nextEp, jump, setPlayIntent, clock]);

  /** 点击循环切换倍速（按剧集记忆，按钮内直接更新文字，无弹窗） */
  const cycleSpeed = useCallback(() => {
    const opts = speedsFor(prefs.speedStep);
    const idx = opts.indexOf(speed);
    const next = opts[(idx + 1) % opts.length]!;
    updateSpeed(next);
    if (mediaRef.current) mediaRef.current.playbackRate = parseFloat(next);
    wakeUi();
  }, [prefs.speedStep, speed, updateSpeed, wakeUi]);

  /** 点击循环切换分辨率（按剧集记忆，按钮内直接更新文字，无弹窗） */
  const cycleQuality = useCallback(() => {
    const idx = QUALITIES.indexOf(quality as (typeof QUALITIES)[number]);
    const next = QUALITIES[(idx + 1) % QUALITIES.length]!;
    updateQuality(next);
    void fetchLink(next, { bypassCache: false, forceStart: started });
    wakeUi();
  }, [quality, updateQuality, fetchLink, started, wakeUi]);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      stageRef.current?.requestFullscreen?.().catch(() => {});
    }
  }, []);

  const togglePip = useCallback(() => {
    if (document.pictureInPictureElement) {
      document.exitPictureInPicture?.().catch(() => {});
    } else {
      videoRef.current?.requestPictureInPicture?.().catch(() => {});
    }
  }, []);

  const applyVolume = useCallback(
    (nextVol: number) => {
      const clamped = Math.max(0, Math.min(1, Math.round(nextVol * 100) / 100));
      setVolume(clamped);
      setMuted(clamped === 0);
      if (mediaRef.current) mediaRef.current.volume = clamped;
      flashHud(clamped === 0 ? "已静音" : `音量 ${Math.round(clamped * 100)}%`);
    },
    [flashHud, setMuted, setVolume],
  );

  // 快捷键（页面级可改 + 防默认滚动 + 全屏/画中画双向 + HUD 反馈）
  useEffect(() => {
    const keys = prefs.shortcuts ?? {};
    const speedOpts = speedsFor(prefs.speedStep);
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) {
        return;
      }
      if (e.key === "Escape") {
        if (sheet) setSheet(false);
        if (moreSheet) setMoreSheet(false);
        if (castSheet) setCastSheet(false);
        return;
      }
      const k = e.key.toLowerCase();
      if (k === "[" || (e.shiftKey && k === "p")) {
        e.preventDefault();
        jump(prevEp);
        return;
      }
      if (k === "]" || (e.shiftKey && k === "n")) {
        e.preventDefault();
        jump(nextEp);
        return;
      }
      const action = resolveShortcutAction(e.key, keys);
      if (!action) return;
      const media = mediaRef.current;
      switch (action) {
        case "play":
          e.preventDefault();
          togglePlay();
          break;
        case "seek-back":
          e.preventDefault();
          if (media && media.duration > 0) {
            const t = Math.max(0, media.currentTime - 5);
            media.currentTime = t;
            clock.set({ position: t });
            flashHud(`快退 5s · ${fmtClock(t)}`);
          }
          break;
        case "seek-fwd":
          e.preventDefault();
          if (media && media.duration > 0) {
            const t = Math.min(media.duration, media.currentTime + 5);
            media.currentTime = t;
            clock.set({ position: t });
            flashHud(`快进 5s · ${fmtClock(t)}`);
          }
          break;
        case "speed-down":
        case "speed-up": {
          e.preventDefault();
          const idx = Math.max(0, speedOpts.indexOf(speed));
          const ni = Math.max(0, Math.min(speedOpts.length - 1, idx + (action === "speed-up" ? 1 : -1)));
          const nextSp = speedOpts[ni]!;
          updateSpeed(nextSp);
          if (media) media.playbackRate = parseFloat(nextSp);
          flashHud(`倍速 ${nextSp}`);
          break;
        }
        case "fullscreen":
          e.preventDefault();
          toggleFullscreen();
          break;
        case "pip":
          e.preventDefault();
          togglePip();
          break;
        case "mute": {
          e.preventDefault();
          const nm = !muted;
          setMuted(nm);
          flashHud(nm ? "已静音" : `音量 ${Math.round(volume * 100)}%`);
          break;
        }
        case "vol-up":
          e.preventDefault();
          applyVolume((muted ? 0 : volume) + 0.1);
          break;
        case "vol-down":
          e.preventDefault();
          applyVolume((muted ? 0 : volume) - 0.1);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prefs.shortcuts, prefs.speedStep, speed, updateSpeed, sheet, moreSheet, castSheet, prevEp, nextEp, volume, muted, setMuted, jump, togglePlay, toggleFullscreen, togglePip, applyVolume, flashHud, clock]);

  // 控制条自动隐藏（播放中 3 秒无操作；仅宽屏生效，窄屏由清屏全屏开关控制）
  useEffect(() => {
    if (isNarrow()) return;
    if (!playing || !ui) return;
    if (sheet || moreSheet || castSheet || scrubbing) return;
    const t = setTimeout(() => setUi(false), 3000);
    return () => clearTimeout(t);
  }, [isNarrow, playing, ui, uiPulse, sheet, moreSheet, castSheet, scrubbing]);

  const seekToSec = useCallback(
    (sec: number) => {
      const c = clock.get();
      const dispDur = c.duration || resume.dur || 0;
      const target = dispDur > 0 ? Math.max(0, Math.min(dispDur, sec)) : Math.max(0, sec);
      const media = mediaRef.current;
      if (media && media.duration > 0) {
        media.currentTime = target;
      }
      clock.set({ position: target });
    },
    [clock, resume.dur],
  );

  // 舞台手势：宽屏单击延迟 220ms 判别双击（播停）+ 双击全屏；
  // 窄屏抖音式三槽竖向全屏翻页（1:1 跟手 / 惯性轻甩 / 边界渐近橡皮筋 / 反悔回弹 / 浮层联动 / 连刷打断）+ 左右 seek / 长按 2× / 单击显隐 / 双击播停
  const clearHold = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  const clearSettleListeners = useCallback(() => {
    const st = settleRef.current;
    if (st.timer) {
      clearTimeout(st.timer);
      st.timer = null;
    }
    if (st.onEnd && trackRef.current) {
      trackRef.current.removeEventListener("transitionend", st.onEnd);
      st.onEnd = null;
    }
    st.mode = "idle";
    st.targetEp = null;
  }, []);

  const clearDragStyles = useCallback(() => {
    const resetEl = (el: HTMLElement | null) => {
      if (!el) return;
      el.style.transition = "";
      el.style.transform = "";
      el.style.opacity = "";
    };
    resetEl(trackRef.current);
    resetEl(pvTopRef.current);
    resetEl(pvRailRef.current);
    resetEl(pvFootRef.current);
    resetEl(bigPlayRef.current);
  }, []);

  // 关键无闪保证：切集或回弹结束归回 idle 后，在 React 新集 DOM commit 完、浏览器绘制前同步清零轨道位移
  useLayoutEffect(() => {
    if (swipePhase === "idle") {
      clearDragStyles();
    }
  }, [swipePhase, epKey, clearDragStyles]);

  /** 拖动每一帧直接驱动 GPU 合成层（零 React 重渲染，保证 60/120fps 跟手顺滑） */
  const applyDragFrame = useCallback((offsetY: number, stageH: number) => {
    const track = trackRef.current;
    if (track) {
      track.style.transition = "none";
      track.style.transform = `translate3d(0, ${offsetY}px, 0)`;
    }
    const fade = Math.max(0, 1 - Math.abs(offsetY) / Math.max(stageH * 0.28, 120));
    const syncChrome = (el: HTMLElement | null, follow: boolean) => {
      if (!el || el.classList.contains("hide")) return;
      el.style.transition = "none";
      if (follow) {
        el.style.transform = `translate3d(0, ${offsetY}px, 0)`;
        el.style.opacity = String(0.15 + 0.85 * fade);
      } else {
        el.style.opacity = String(fade);
      }
    };
    syncChrome(pvRailRef.current, true);
    syncChrome(pvFootRef.current, true);
    syncChrome(pvTopRef.current, false);
    const bp = bigPlayRef.current;
    if (bp) {
      bp.style.transition = "none";
      bp.style.transform = `translate(-50%, calc(-50% + ${offsetY}px))`;
      bp.style.opacity = String(fade);
    }
  }, []);

  const animateTrackTo = useCallback(
    (targetY: number, durationMs: number, easing: string, committing: boolean) => {
      const track = trackRef.current;
      if (track) {
        track.style.transition = `transform ${durationMs}ms ${easing}`;
        track.style.transform = `translate3d(0, ${targetY}px, 0)`;
      }
      const syncChrome = (el: HTMLElement | null, follow: boolean) => {
        if (!el || el.classList.contains("hide")) return;
        if (follow) {
          el.style.transition = `transform ${durationMs}ms ${easing}, opacity ${Math.min(durationMs, 220)}ms ease-out`;
          el.style.transform = `translate3d(0, ${targetY}px, 0)`;
          el.style.opacity = committing ? "0" : "1";
        } else {
          el.style.transition = "opacity 170ms ease-out";
          el.style.opacity = committing ? "0" : "1";
        }
      };
      syncChrome(pvRailRef.current, true);
      syncChrome(pvFootRef.current, true);
      syncChrome(pvTopRef.current, false);
      const bp = bigPlayRef.current;
      if (bp) {
        bp.style.transition = `transform ${durationMs}ms ${easing}, opacity 160ms ease-out`;
        bp.style.transform = committing
          ? `translate(-50%, calc(-50% + ${targetY}px))`
          : "translate(-50%, -50%)";
        bp.style.opacity = committing ? "0" : "1";
      }
    },
    [],
  );

  const settleCommitNow = useCallback(
    (targetEp: number) => {
      clearSettleListeners();
      setBoundaryEdge(null);
      setSwipePhase("idle");
      switchEpInPlace(targetEp);
    },
    [clearSettleListeners, switchEpInPlace],
  );

  const onStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isNarrow()) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    clearHold();

    let baseOffsetY = 0;
    const st = settleRef.current;
    if (st.mode === "committing" && st.targetEp !== null) {
      // 连刷打断：立刻完成上一集落位，无阻塞进入新一轮滑动
      settleCommitNow(st.targetEp);
    } else if (st.mode === "snapping") {
      // 回弹中途二次落指：接住当前视觉位置继续拖动
      baseOffsetY = readTranslateY(trackRef.current);
      clearSettleListeners();
      const stageH = stageRef.current?.clientHeight || 680;
      applyDragFrame(baseOffsetY, stageH);
      setSwipePhase("dragging");
    }

    // 手势起点读时钟快照：同步取当前位置，不依赖可能过期的闭包渲染值（0002 §2.1）
    const clockNow = clock.get();
    const gestureStartPos = clockNow.scrubSec ?? (started || clockNow.position > 0 ? clockNow.position : resume.pos);
    const rotated = isStageRotated();
    const pt = toStagePoint(e.clientX, e.clientY, rotated);
    gestureRef.current = {
      active: true,
      pointerId: e.pointerId,
      captured: false,
      rotated,
      x0: pt.x,
      y0: pt.y,
      lockY: pt.y,
      baseOffsetY,
      lastOffsetY: baseOffsetY,
      startPos: gestureStartPos,
      mode: baseOffsetY !== 0 ? "swipe" : "idle",
      seekTarget: gestureStartPos,
      samples: [{ y: pt.y, t: e.timeStamp || performance.now() }],
      prefetchedDir: 0,
    };

    if (baseOffsetY === 0) {
      holdTimerRef.current = setTimeout(() => {
        const g = gestureRef.current;
        if (!g.active || g.mode !== "idle") return;
        const media = mediaRef.current;
        if (media && playing) {
          g.mode = "hold";
          media.playbackRate = 2;
          setHold2x(true);
        }
      }, 450);
    }
  };

  const onStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isNarrow()) return;
    const g = gestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId) return;
    const pt = toStagePoint(e.clientX, e.clientY, g.rotated);
    const dx = pt.x - g.x0;
    const dy = pt.y - g.y0;
    const dispDur = clock.get().duration || resume.dur;
    if (g.mode === "idle") {
      if (Math.hypot(dx, dy) < SWIPE_LOCK_PX) return;
      clearHold();
      if (Math.abs(dx) > Math.abs(dy) * 1.15 && dispDur > 0) {
        g.mode = "seek";
      } else {
        g.mode = "swipe";
        // 扣除起手死区，避免画面第一帧跳变 8px
        g.lockY = pt.y;
        setSwipePhase("dragging");
      }
      if (!g.captured) {
        try {
          stageRef.current?.setPointerCapture?.(e.pointerId);
          g.captured = true;
        } catch {
          // 合成鼠标事件等场景不支持 pointer capture，静默跳过
        }
      }
    }
    if (g.mode === "seek") {
      const width = stageRef.current?.clientWidth || 390;
      const span = Math.min(dispDur, 90);
      const delta = (dx / width) * span;
      const target = Math.max(0, Math.min(dispDur, g.startPos + delta));
      g.seekTarget = target;
      clock.set({ scrubSec: target });
      const sign = delta >= 0 ? "+" : "-";
      flashHud(`${fmtClock(target)} / ${fmtClock(dispDur)} (${sign}${Math.round(Math.abs(delta))}s)`, 900);
    } else if (g.mode === "swipe") {
      const now = e.timeStamp || performance.now();
      pushVelocitySample(g.samples, pt.y, now);
      const stageH = stageRef.current?.clientHeight || 680;
      const rawDelta = g.baseOffsetY + (pt.y - g.lockY);
      const offsetY = computeTrackOffset(rawDelta, stageH, Boolean(prevEp), Boolean(nextEp));
      g.lastOffsetY = offsetY;
      applyDragFrame(offsetY, stageH);

      // 滑动起手即提前预热目标集（与手势并行，缩短落位后起播等待）
      if (rawDelta < -12 && nextEp && g.prefetchedDir !== 1) {
        g.prefetchedDir = 1;
        prefetchEp(nextEp);
      } else if (rawDelta > 12 && prevEp && g.prefetchedDir !== -1) {
        g.prefetchedDir = -1;
        prefetchEp(prevEp);
      }

      // 仅在到达首/尾集边界且拉过阈值时展示克制边缘提示
      const nextEdge: null | "first" | "last" =
        rawDelta < -BOUNDARY_HINT_PULL_PX && !nextEp
          ? "last"
          : rawDelta > BOUNDARY_HINT_PULL_PX && !prevEp
            ? "first"
            : null;
      setBoundaryEdge((prev) => (prev === nextEdge ? prev : nextEdge));
    }
  };

  const finishNarrowGesture = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    if (!isNarrow()) return;
    clearHold();
    const g = gestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId) return;
    gestureRef.current.active = false;
    if (g.captured) {
      try {
        stageRef.current?.releasePointerCapture?.(e.pointerId);
      } catch {
        // ignore
      }
      g.captured = false;
    }
    const mode = g.mode;

    if (mode === "hold") {
      setHold2x(false);
      if (mediaRef.current) mediaRef.current.playbackRate = parseFloat(speed);
      return;
    }
    if (mode === "seek") {
      clock.set({ scrubSec: null });
      if (!cancelled) seekToSec(g.seekTarget);
      return;
    }
    if (mode === "swipe") {
      const now = e.timeStamp || performance.now();
      const stageH = stageRef.current?.clientHeight || 680;
      const offsetY = g.lastOffsetY;
      const velocityY = cancelled ? 0 : computeVelocity(g.samples, now);
      const decision = cancelled
        ? { action: "snap-back" as const }
        : decideSwipeCommit({
            offsetY,
            velocityY,
            stageHeight: stageH,
            hasPrev: Boolean(prevEp),
            hasNext: Boolean(nextEp),
          });

      setBoundaryEdge(null);

      if (decision.action === "next" && nextEp) {
        suppressPauseUntilRef.current = Date.now() + 600;
        if (!videoUnlockedRef.current) {
          pendingTouchUnlockRef.current = true;
          unlockVideoForAutoplay();
        } else {
          mediaRef.current?.pause();
        }
        prefetchEp(nextEp);
        const remaining = stageH + offsetY;
        if (remaining <= 1) {
          settleCommitNow(nextEp);
          return;
        }
        const dur = computeSettleDuration(remaining, velocityY, "commit", prefersReducedMotion());
        setSwipePhase("committing");
        clearSettleListeners();
        settleRef.current.mode = "committing";
        settleRef.current.targetEp = nextEp;
        const done = () => settleCommitNow(nextEp);
        const onEnd = (ev: TransitionEvent) => {
          if (ev.target === trackRef.current && ev.propertyName === "transform") done();
        };
        settleRef.current.onEnd = onEnd;
        trackRef.current?.addEventListener("transitionend", onEnd);
        settleRef.current.timer = setTimeout(done, dur + 55);
        animateTrackTo(-stageH, dur, COMMIT_EASING, true);
        return;
      }

      if (decision.action === "prev" && prevEp) {
        suppressPauseUntilRef.current = Date.now() + 600;
        if (!videoUnlockedRef.current) {
          pendingTouchUnlockRef.current = true;
          unlockVideoForAutoplay();
        } else {
          mediaRef.current?.pause();
        }
        prefetchEp(prevEp);
        const remaining = stageH - offsetY;
        if (remaining <= 1) {
          settleCommitNow(prevEp);
          return;
        }
        const dur = computeSettleDuration(remaining, velocityY, "commit", prefersReducedMotion());
        setSwipePhase("committing");
        clearSettleListeners();
        settleRef.current.mode = "committing";
        settleRef.current.targetEp = prevEp;
        const done = () => settleCommitNow(prevEp);
        const onEnd = (ev: TransitionEvent) => {
          if (ev.target === trackRef.current && ev.propertyName === "transform") done();
        };
        settleRef.current.onEnd = onEnd;
        trackRef.current?.addEventListener("transitionend", onEnd);
        settleRef.current.timer = setTimeout(done, dur + 55);
        animateTrackTo(stageH, dur, COMMIT_EASING, true);
        return;
      }

      // 回弹当前集
      if (decision.boundary === "first") toast("已经是第一集");
      else if (decision.boundary === "last") toast("已经是最后一集");

      if (Math.abs(offsetY) <= 1) {
        clearSettleListeners();
        setSwipePhase("idle");
        return;
      }
      const dur = computeSettleDuration(Math.abs(offsetY), velocityY, "snap-back", prefersReducedMotion());
      setSwipePhase("snapping");
      clearSettleListeners();
      settleRef.current.mode = "snapping";
      const done = () => {
        clearSettleListeners();
        setSwipePhase("idle");
      };
      const onEnd = (ev: TransitionEvent) => {
        if (ev.target === trackRef.current && ev.propertyName === "transform") done();
      };
      settleRef.current.onEnd = onEnd;
      trackRef.current?.addEventListener("transitionend", onEnd);
      settleRef.current.timer = setTimeout(done, dur + 55);
      animateTrackTo(0, dur, SNAP_EASING, false);
      return;
    }
    if (cancelled) return;

    // 窄屏单击立即切换播放/暂停（红果逻辑）
    const next = !playing;
    if (!next) suppressBigPlayUntilRef.current = Date.now() + 300;
    setPlayIntent(next);
  };

  /** 桌面舞台单击处理：双击第二击早退，单击延迟 220ms 执行（见下 onStageClickDesktop） */
  const onStageClickDesktop = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isNarrow()) return;
    // 双击的第二击（detail>=2）不再排队：由 onDoubleClick 统一处理全屏，并清掉第一击排下的播停
    if (e.detail >= 2) {
      clearDesktopClickTimer();
      return;
    }
    // 单击延迟 220ms 执行，给双击全屏留出取消窗口，消除「先暂停再全屏」闪烁
    clearDesktopClickTimer();
    desktopClickTimerRef.current = setTimeout(() => {
      desktopClickTimerRef.current = null;
      togglePlay();
    }, 220);
  };

  const onStageDblClickDesktop = () => {
    if (isNarrow()) return;
    // 双击：取消待执行的单击播停，直接全屏
    clearDesktopClickTimer();
    toggleFullscreen();
  };

  const toggleFav = useCallback(() => {
    api
      .post<{ favorited: boolean }>("/api/favorites", {
        seriesId: sid,
        source: detail?.summary.source ?? "hongguo",
        title: detail?.summary.title ?? "",
        cover: detail?.summary.cover ?? "",
        tags: detail?.summary.tags.join("·") ?? "",
      })
      .then((r) => {
        favCache.set(seriesKey, r.favorited);
        setFav(r.favorited);
        toast(r.favorited ? "已加入收藏" : "已取消收藏");
      })
      .catch(() => toast("操作失败，请重试"));
  }, [sid, detail, seriesKey, toast]);

  const downloadCurrentEp = useCallback(() => {
    if (downloading || isLockedEp) return;
    setDownloading(true);
    toast("正在取下载地址…");
    api
      .post<{ items: DownloadItem[] }>(withSource(`/api/series/${sid}/download`, source), {
        eps: [cur],
        quality,
        seriesTitle: detail?.summary.title ?? "",
      })
      .then(async (r) => {
        const it = r.items[0];
        if (!it?.ok || !it.url) {
          toast(it?.reason ?? "该集没有可下载的片源");
          return;
        }
        if (it.key) toast("这一集是加密流，正在解密…");
        const failed = await saveMedia(it);
        toast(failed ?? "已发起下载");
      })
      .catch(() => toast("取下载地址失败，请重试"))
      .finally(() => setDownloading(false));
  }, [downloading, isLockedEp, sid, cur, quality, source, detail, toast]);

  const openDetail = useCallback(() => pushTo(`/series/${sid}`), [pushTo, sid]);

  const openEpisodeSheet = useCallback(() => {
    setMoreSheet(false);
    setCastSheet(false);
    setSheet(true);
  }, []);

  const openMoreSheet = useCallback(() => {
    setSheet(false);
    setCastSheet(false);
    setMoreSheet(true);
  }, []);

  const refreshTvDevices = useCallback(async () => {
    setTvLoading(true);
    try {
      const res = await api.get<{ devices: TvDeviceSummary[] }>("/api/tv/devices");
      setTvDevices(res.devices);
    } catch {
      /* 忽略瞬态错误 */
    } finally {
      setTvLoading(false);
    }
  }, []);

  const openCastSheet = useCallback(() => {
    setSheet(false);
    setMoreSheet(false);
    setCastNotice("");
    setCastSheet(true);
    void refreshTvDevices();
  }, [refreshTvDevices]);

  const handleCastToTv = useCallback(
    async (deviceId: string) => {
      if (isLockedEp) return;
      const pos = Math.floor(clock.get().position || resume.pos || 0);
      const srcName = detail?.summary.source ?? source ?? "hongguo";
      // 立即暂停手机端播放器，释放手机端占用
      setPlayIntent(false);
      try {
        await api.post(`/api/tv/devices/${encodeURIComponent(deviceId)}/command`, {
          type: "load",
          seriesId: sid,
          source: srcName,
          ep: cur,
          positionSec: pos,
          quality,
          speed,
          title: detail?.summary.title,
          cover: detail?.summary.cover,
        });
        setActiveTvId(deviceId);
        setActiveTvStatus({
          seriesId: sid,
          source: srcName,
          title: detail?.summary.title ?? "",
          cover: detail?.summary.cover ?? "",
          ep: cur,
          totalEps: total,
          updatedEps,
          playing: true,
          positionSec: pos,
          durationSec: Math.floor(clock.get().duration || resume.dur || 0),
          speed,
          quality,
          volume: 1,
          muted: false,
          state: "loading",
        });
        toast("已投屏到电视，现在可以锁屏或切出页面");
      } catch (e) {
        void refreshTvDevices();
        toast(e instanceof Error ? e.message : "投屏失败，请确认电视端保持在线");
      }
    },
    [
      isLockedEp,
      clock,
      resume.pos,
      resume.dur,
      detail,
      source,
      setPlayIntent,
      sid,
      cur,
      quality,
      speed,
      total,
      updatedEps,
      toast,
      refreshTvDevices,
    ],
  );

  const handleTvCommand = useCallback(
    (cmd: TvCommandPayload) => {
      if (!activeTvId) return;
      // 乐观更新遥控界面态
      setActiveTvStatus((prev) => {
        if (!prev) return prev;
        switch (cmd.type) {
          case "play":
            return { ...prev, playing: true, state: "playing" };
          case "pause":
            return { ...prev, playing: false, state: "paused" };
          case "seek":
            return { ...prev, positionSec: Math.floor(cmd.positionSec) };
          case "speed":
            return { ...prev, speed: cmd.speed };
          case "quality":
            return { ...prev, quality: cmd.quality, state: "loading" };
          case "volume":
            return {
              ...prev,
              volume: cmd.volume,
              muted: cmd.muted ?? cmd.volume === 0,
            };
          case "load":
            return {
              ...prev,
              seriesId: cmd.seriesId,
              source: cmd.source,
              ep: cmd.ep,
              positionSec: Math.floor(cmd.positionSec),
              quality: cmd.quality,
              speed: cmd.speed,
              playing: true,
              state: "loading",
            };
          default:
            return prev;
        }
      });
      api
        .post(`/api/tv/devices/${encodeURIComponent(activeTvId)}/command`, cmd)
        .catch(() => {
          toast("指令发送失败，请检查电视端是否在线");
          void refreshTvDevices();
        });
    },
    [activeTvId, toast, refreshTvDevices],
  );

  const handleStopTvCast = useCallback(() => {
    const devId = activeTvId;
    const st = activeTvStatus;
    setActiveTvId(null);
    setActiveTvStatus(null);
    if (devId) {
      api
        .post(`/api/tv/devices/${encodeURIComponent(devId)}/command`, { type: "stop" })
        .catch(() => {});
    }
    if (st && st.seriesId === sid && st.ep >= 1) {
      const targetPos = Math.max(0, st.positionSec || 0);
      if (st.ep !== cur) {
        pendingSeekRef.current = { epKey: `${seriesKey}:${st.ep}`, pos: targetPos };
        switchEpInPlace(st.ep);
      } else {
        if (targetPos > 0) seekToSec(targetPos);
        setPlayIntent(true);
      }
    }
    toast("已结束电视投屏");
  }, [activeTvId, activeTvStatus, sid, cur, seriesKey, switchEpInPlace, seekToSec, setPlayIntent, toast]);

  const toggleMobileFullscreen = useCallback(() => {
    setSheet(false);
    setMoreSheet(false);
    setCastSheet(false);
    const next = !cleanScreen;
    setCleanScreen(next);
    if (next) {
      const shouldRotate = isNarrow() && !activeTvId && isLandscapeVideo(videoRef.current, link);
      if (shouldRotate && !manualLandscape) setAutoLandscape(true);
      // 对外层 .bodyplay 发起全屏，让 .playpage.landscape 在不支持方向锁的浏览器里仍可按容器查询正常旋转 90°
      const fsTarget = playpageRef.current?.parentElement ?? playpageRef.current;
      const req = fsTarget?.requestFullscreen?.();
      if (req && typeof req.then === "function") {
        req
          .then(() => {
            if (!shouldRotate && !(isNarrow() && manualLandscape)) return;
            void lockScreenLandscape().then((locked) => {
              if (!locked) return;
              if (document.fullscreenElement) orientationLockedRef.current = true;
              else unlockScreenOrientation();
            });
          })
          .catch(() => {});
      }
    } else {
      setAutoLandscape(false);
      if (orientationLockedRef.current) {
        orientationLockedRef.current = false;
        unlockScreenOrientation();
      }
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      }
    }
  }, [cleanScreen, isNarrow, activeTvId, link, manualLandscape]);

  const setLandscapeMode = useCallback(
    (next: boolean) => {
      setAutoLandscape(false);
      patchSeriesPlayPref(seriesKey, { landscape: next });
      setLandscapeState({ key: seriesKey, value: next });
      flashHud(next ? "已切换横屏" : "已恢复竖屏", 900);
    },
    [seriesKey, flashHud],
  );

  const handleSelectQuality = useCallback(
    (q: string) => {
      if (q === quality) return;
      setCastPlaintextOverride(null);
      updateQuality(q);
      void fetchLink(q, { bypassCache: false, forceStart: started });
      wakeUi();
    },
    [quality, updateQuality, fetchLink, started, wakeUi],
  );

  const handleTriggerCast = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    if (castTarget.kind !== "direct" && castTarget.kind !== "plaintext-fallback") return;
    const targetUrl = castTarget.url;
    setCastNotice("");

    if (castTarget.kind === "plaintext-fallback") {
      setCastPlaintextOverride({ epKey, url: targetUrl });
    }
    if (appliedVideoRef.current.epKey !== epKey || appliedVideoRef.current.src !== targetUrl || !video.getAttribute("src")) {
      unlockingVideoRef.current = false;
      suppressPauseUntilRef.current = Date.now() + 500;
      if (video.srcObject) video.srcObject = null;
      appliedVideoRef.current = { epKey, src: targetUrl };
      video.src = targetUrl;
      video.muted = muted;
      video.volume = muted ? 0 : volume;
      video.playbackRate = parseFloat(speed);
      try {
        video.load();
      } catch {
        /* ignore */
      }
    }
    if (!started || !playing) {
      desiredPlayRef.current = { key: epKey, want: true, ts: Date.now() };
      patchPlay({ started: true, playing: true });
      video.play().catch(() => {});
    }

    const res = await triggerNativeCast(video, castSupport);
    if (!res.ok) {
      if (res.cancelled) {
        toast("已取消投屏");
      } else {
        setCastNotice(res.message);
      }
    }
  }, [castTarget, castSupport, epKey, muted, volume, speed, started, playing, patchPlay, toast]);

  const handleCopyCastUrl = useCallback(
    async (url: string) => {
      const ok = await copyTextToClipboard(url);
      if (ok) toast("已复制本集直链，可粘贴到投屏 App");
      else toast("复制失败，请手动长按外部打开");
      return ok;
    },
    [toast],
  );

  const isBusy = !castOverrideUrl && (play.progress !== null || soft === "loading");
  const hasError = Boolean(isLockedEp || locked || (!castOverrideUrl && (play.error || softFailed)) || failMsg);
  const uiVis = hasError || !playing || ui || sheet || moreSheet || castSheet || scrubbing || isBusy;
  const narrowChromeVis = hasError || !cleanScreen;
  const showBigPlay = !hasError && !playing && !isBusy && !linkLoading;
  const stopProp = (e: React.SyntheticEvent) => e.stopPropagation();

  const qualityLabel = quality === "auto" ? "自动" : quality;
  const showSwipeSlots = swipePhase !== "idle";
  const showVideo = Boolean(!isLockedEp && !locked && started && activePlaySrc && (useSoft ? soft === "active" : videoReady));
  const isDescExpanded = descExpanded?.epKey === epKey && descExpanded.open;
  const serial = detail?.summary.status === "serial";
  const statusUnknown = Boolean(detail?.summary.statusUnknown);
  const activeTvDevice = useMemo(() => {
    if (!activeTvId) return null;
    return (
      tvDevices.find((d) => d.deviceId === activeTvId) ?? {
        deviceId: activeTvId,
        name: "客厅电视",
        code: "----",
        connectedAt: 0,
        lastSeenAt: 0,
        status: activeTvStatus,
      }
    );
  }, [activeTvId, tvDevices, activeTvStatus]);
  const isAnyCastActive = Boolean(activeTvId) || castState === "connected";
  const epSummaryText = detail
    ? serial
      ? `选集 · 更新至${updatedEps}集 / 共${total}集`
      : `选集 · 全${total}集${statusUnknown ? "" : " · 已完结"}`
    : `选集 · 第${cur}集`;

  return (
    <SiteShell>
      <div ref={playpageRef} className={"playpage" + (landscape ? " landscape" : "") + (cleanScreen ? " clean" : "")}>
        <div className="stagebox">
          <div
            className={"stage" + (!uiVis && playing ? " idle" : "") + (showSwipeSlots ? " swiping" : "")}
            data-testid="stage"
            ref={stageRef}
            style={{ "--pf": `url('${detail?.summary.cover ?? ""}')` } as React.CSSProperties}
            onPointerDown={onStagePointerDown}
            onPointerMove={onStagePointerMove}
            onPointerUp={(e) => finishNarrowGesture(e, false)}
            onPointerCancel={(e) => finishNarrowGesture(e, true)}
            onTouchEnd={() => {
              if (pendingTouchUnlockRef.current) {
                pendingTouchUnlockRef.current = false;
                unlockVideoForAutoplay();
              }
            }}
            onClick={onStageClickDesktop}
            onDoubleClick={onStageDblClickDesktop}
            onMouseMove={() => {
              if (!isNarrow()) wakeUi();
            }}
          >
            <div className="stage-track" ref={trackRef}>
              {showSwipeSlots && prevEp && (
                <div className="stage-slide stage-slide-prev" aria-hidden="true">
                  <div className="blur" />
                  <div className="frame" />
                  <div className="stage-peek">
                    <span className="stage-peek-ep">第 {prevEp} 集</span>
                    {detail?.summary.title && <span className="stage-peek-title">{detail.summary.title}</span>}
                  </div>
                </div>
              )}
              <div className="stage-slide stage-slide-cur">
                <div className="blur" />
                {!videoReady && <div className="frame" />}
                <video
                  ref={(el) => {
                    videoRef.current = el;
                    if (!useSoft) mediaRef.current = el;
                    if (el) {
                      (el as HTMLVideoElement & { referrerPolicy?: string }).referrerPolicy = "no-referrer";
                      el.setAttribute("x-webkit-airplay", "allow");
                      el.disableRemotePlayback = false;
                    }
                  }}
                  playsInline
                  preload="metadata"
                  muted={useSoft ? undefined : muted}
                  style={showVideo ? undefined : { opacity: 0, pointerEvents: "none" }}
                  onLoadedMetadata={
                    useSoft
                      ? undefined
                      : () => {
                          if (unlockingVideoRef.current || !appliedVideoRef.current.src) return;
                          const v = videoRef.current;
                          mediaReady(v);
                          if (v && v.paused && desiredPlayRef.current.key === epKey && desiredPlayRef.current.want) {
                            attemptNativePlay(v, epKey);
                          }
                        }
                  }
                  onLoadedData={
                    useSoft
                      ? undefined
                      : () => {
                          if (unlockingVideoRef.current || !appliedVideoRef.current.src) return;
                          patchPlay({ videoReady: true });
                        }
                  }
                  onCanPlay={
                    useSoft
                      ? undefined
                      : () => {
                          if (unlockingVideoRef.current || !appliedVideoRef.current.src) return;
                          const v = videoRef.current;
                          if (v && v.paused && desiredPlayRef.current.key === epKey && desiredPlayRef.current.want) {
                            attemptNativePlay(v, epKey);
                          }
                        }
                  }
                  onProgress={
                    useSoft
                      ? undefined
                      : (e) => {
                          if (unlockingVideoRef.current || !appliedVideoRef.current.src) return;
                          const v = e.currentTarget;
                          if (v.buffered.length > 0) {
                            clock.set({ buffered: v.buffered.end(v.buffered.length - 1) });
                          }
                        }
                  }
                  onTimeUpdate={
                    useSoft
                      ? undefined
                      : (e) => {
                          if (unlockingVideoRef.current || !appliedVideoRef.current.src) return;
                          clock.set({ position: e.currentTarget.currentTime });
                        }
                  }
                  onPlay={
                    useSoft
                      ? undefined
                      : () => {
                          if (unlockingVideoRef.current || !appliedVideoRef.current.src) return;
                          videoUnlockedRef.current = true;
                          syncMediaPlaying(true);
                        }
                  }
                  onPlaying={
                    useSoft
                      ? undefined
                      : () => {
                          if (unlockingVideoRef.current || !appliedVideoRef.current.src) return;
                          videoUnlockedRef.current = true;
                          syncMediaPlaying(true, true);
                        }
                  }
                  onPause={
                    useSoft
                      ? undefined
                      : () => {
                          if (
                            unlockingVideoRef.current ||
                            !appliedVideoRef.current.src ||
                            Date.now() < suppressPauseUntilRef.current
                          ) {
                            return;
                          }
                          syncMediaPlaying(false);
                        }
                  }
                  onEnded={
                    useSoft
                      ? undefined
                      : () => {
                          if (unlockingVideoRef.current || !appliedVideoRef.current.src) return;
                          onEnded();
                        }
                  }
                  onError={
                    useSoft
                      ? undefined
                      : () => {
                          if (unlockingVideoRef.current || !appliedVideoRef.current.src) return;
                          onNativeError();
                        }
                  }
                />
              </div>
              {showSwipeSlots && nextEp && (
                <div className="stage-slide stage-slide-next" aria-hidden="true">
                  <div className="blur" />
                  <div className="frame" />
                  <div className="stage-peek">
                    <span className="stage-peek-ep">第 {nextEp} 集</span>
                    {detail?.summary.title && <span className="stage-peek-title">{detail.summary.title}</span>}
                  </div>
                </div>
              )}
            </div>

            {/* 等待态：加密流解密 / 软解加载解码器 */}
            {isBusy && (
              <div
                className="pbusy"
                data-testid="decrypting"
                onClick={stopProp}
                onDoubleClick={stopProp}
                onPointerDown={stopProp}
                onPointerUp={stopProp}
              >
                <b>{play.progress !== null ? `正在解密 ${play.progress}%` : "正在加载解码器…"}</b>
                <div className="pbusy-bar">
                  <i style={{ width: `${play.progress ?? 35}%` }} />
                </div>
                <div className="pbusy-sub">
                  {play.progress !== null
                    ? "这一集是加密流，在本机解密后播放"
                    : "这台设备的浏览器不能直接播放这种编码，正在准备软解"}
                </div>
              </div>
            )}

            {/* 居中大播放按钮（待播/暂停态清晰可见） */}
            {showBigPlay && (
              <button
                ref={bigPlayRef}
                type="button"
                className="bigp"
                aria-label="播放"
                onClick={(e) => {
                  e.stopPropagation();
                  if (Date.now() < suppressBigPlayUntilRef.current) return;
                  setPlayIntent(true);
                }}
                onDoubleClick={stopProp}
                onPointerDown={stopProp}
                onPointerUp={stopProp}
              >
                <Ic n="play" s={22} fill="currentColor" />
              </button>
            )}

            {/* 轻量操作反馈 HUD 与首/尾集边界提示 */}
            {hold2x && <div className="phud-top">2.0× 快进中</div>}
            {boundaryEdge === "first" && <div className="swipe-edge top">已经是第一集</div>}
            {boundaryEdge === "last" && <div className="swipe-edge bottom">已经是最后一集</div>}
            {hud && !hold2x && !boundaryEdge && <div className="phud">{hud}</div>}

            {/* 无法播放态 */}
            {hasError && !isBusy && (
              <div
                className="playfail"
                data-testid="playfail"
                onClick={stopProp}
                onDoubleClick={stopProp}
                onPointerDown={stopProp}
                onPointerUp={stopProp}
              >
                <Ic n="lock" s={34} />
                <b style={{ fontSize: 16 }}>
                  {isLockedEp
                    ? "该集无法在浏览器播放"
                    : softFailed
                      ? "本集解码失败"
                      : play.error
                        ? "本集解密失败"
                        : "本集暂时无法播放"}
                </b>
                <div style={{ fontSize: 12.5, color: "var(--media-text-subtle)", maxWidth: 380 }}>
                  {play.error ||
                    failMsg ||
                    (isLockedEp
                      ? "此集仅提供 ByteVC2 编码流,浏览器无解码方案(与官方 Web 行为一致)。可尝试其他集或等待转码源。"
                      : "取链失败，可稍后重试或降低清晰度。")}
                </div>
                <div style={{ display: "flex", gap: 10 }}>
                  <button
                    className="btn pri"
                    onClick={() => {
                      if (softFailed) {
                        patchLink({ failMsg: "" });
                        patchPlay((s) => ({ soft: "idle", softAttempt: s.softAttempt + 1 }));
                        toast("正在重试播放");
                      } else if (play.error) {
                        patchLink({ failMsg: "" });
                        play.retry();
                        toast("正在重试解密");
                      } else {
                        const now = Date.now();
                        if (now - lastRetryAtRef.current < RETRY_COOLDOWN_MS) {
                          toast("请稍后再试");
                          return;
                        }
                        lastRetryAtRef.current = now;
                        patchLink({ failMsg: "" });
                        void fetchLink(quality, { bypassCache: true, forceStart: true });
                        toast("已重试取链");
                      }
                    }}
                  >
                    {softFailed ? "重试播放" : play.error ? "重试解密" : "重试取链"}
                  </button>
                  <button className="btn" onClick={openDetail}>
                    返回详情
                  </button>
                </div>
              </div>
            )}

            {/* 窄屏顶栏（红果同款：< 第X集 + 投屏 + 倍速 + 更多） */}
            <div
              ref={pvTopRef}
              className={"pvtop" + (narrowChromeVis ? "" : " hide")}
              onClick={stopProp}
              onDoubleClick={stopProp}
              onPointerDown={stopProp}
              onPointerUp={stopProp}
            >
              <button type="button" className="pvtop-back" onClick={goBack} aria-label="返回">
                <Ic n="chevron-left" s={22} />
                <span>
                  第{cur}集{isLockedEp ? " (锁定)" : ""}
                </span>
              </button>
              <div className="pvtop-acts">
                {!isLockedEp && (
                  <>
                    <button
                      type="button"
                      className={"pvtop-btn" + (isAnyCastActive ? " on" : "")}
                      onClick={openCastSheet}
                      aria-label="投屏"
                    >
                      <Ic n="cast" s={19} />
                    </button>
                    <button
                      type="button"
                      className="pvtop-btn pvtop-speed"
                      onClick={cycleSpeed}
                      aria-label="切换倍速"
                    >
                      <Ic n="gauge" s={17} />
                      <span>{speed}</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="pvtop-btn"
                  onClick={openMoreSheet}
                  aria-label="更多"
                >
                  <Ic n="ellipsis-vertical" s={20} />
                </button>
              </div>
            </div>

            {/* 宽屏顶栏（自动连播与预热常驻开启，仅保留返回、标题与侧栏折叠图标） */}
            <div
              className={"svtop" + (uiVis ? "" : " hide")}
              onClick={stopProp}
              onDoubleClick={stopProp}
              onPointerDown={stopProp}
              onPointerUp={stopProp}
            >
              <button className="vbtn vicon" onClick={goBack} aria-label="返回" title="返回">
                <Ic n="chevron-left" s={15} />
              </button>
              <span className="t">
                {detail?.summary.title ?? ""} · 第 {cur} 集{isLockedEp ? "(锁定)" : ""}
              </span>
              <button
                className="vbtn vicon"
                aria-label={panelOpen ? "收起选集栏" : "展开选集栏"}
                title={panelOpen ? "收起选集栏" : "展开选集栏"}
                onClick={() => setPanelOpen((v) => !v)}
              >
                <Ic n={panelOpen ? "panel-right-close" : "panel-right-open"} s={15} />
              </button>
            </div>

            {!isLockedEp && (
              <>
                {/* 窄屏右侧悬浮操作轨（红果极简风：收藏 + 下载） */}
                <div
                  ref={pvRailRef}
                  className={"pvrail" + (narrowChromeVis ? "" : " hide")}
                  onClick={stopProp}
                  onDoubleClick={stopProp}
                  onPointerDown={stopProp}
                  onPointerUp={stopProp}
                >
                  <button type="button" onClick={toggleFav} aria-label={fav ? "取消收藏" : "收藏"}>
                    <span className={"ri" + (fav ? " hot" : "")}>
                      <Ic n="heart" s={24} fill={fav ? "currentColor" : "none"} />
                    </span>
                    <span>{fav ? "已收藏" : "收藏"}</span>
                  </button>
                  <button type="button" onClick={downloadCurrentEp} disabled={downloading} aria-label="下载本集">
                    <span className="ri">
                      <Ic n="download" s={24} />
                    </span>
                    <span>{downloading ? "取链中" : "下载"}</span>
                  </button>
                </div>

                {/* 窄屏底部信息与贴边细进度条 */}
                <div
                  ref={pvFootRef}
                  className={"pvfoot" + (narrowChromeVis ? "" : " hide")}
                  onClick={stopProp}
                  onDoubleClick={stopProp}
                  onPointerDown={stopProp}
                  onPointerUp={stopProp}
                >
                  <div className="pvinfo">
                    {/* 仅在已连上电视/无线目标时展示：iOS Safari 未开电视时也可能误报 remote.state === "connecting" */}
                    {isAnyCastActive && (
                      <button type="button" className="pvcast-pill" onClick={openCastSheet}>
                        <Ic n="cast" s={12} />
                        <span>
                          {activeTvId
                            ? `已投屏至「${activeTvDevice?.name ?? "客厅电视"}」· 遥控`
                            : "正在投屏 · 管理"}
                        </span>
                      </button>
                    )}
                    <button type="button" className="pvinfo-title" onClick={openDetail} aria-label="详情">
                      <span>{detail?.summary.title ?? ""}</span>
                      <Ic n="chevron-right" s={15} />
                    </button>
                    {(detail?.desc || detail?.summary.tags.length) && (
                      <div className={"pvinfo-desc" + (isDescExpanded ? " expanded" : "")}>
                        {isDescExpanded ? (
                          <>
                            {(detail.summary.tags.length > 0 || detail.publicData.score !== null) && (
                              <div className="pvinfo-tags">
                                {detail.summary.tags.join(" · ")}
                                {detail.publicData.score !== null ? ` · ${detail.publicData.score}分` : ""}
                              </div>
                            )}
                            <div className="pvinfo-full">{detail.desc}</div>
                            <button
                              type="button"
                              className="pvinfo-toggle"
                              onClick={() => setDescExpanded({ epKey, open: false })}
                            >
                              收起
                            </button>
                          </>
                        ) : (
                          <>
                            <span className="pvinfo-snippet">
                              {detail.desc || detail.summary.tags.join(" · ")}
                            </span>
                            <button
                              type="button"
                              className="pvinfo-toggle"
                              onClick={() => setDescExpanded({ epKey, open: true })}
                            >
                              展开
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <PlayProgress
                    clock={clock}
                    kind="narrow"
                    started={started}
                    resumePos={resume.pos}
                    resumeDur={resume.dur}
                    seekToSec={seekToSec}
                    isNarrow={isNarrow}
                    flashHud={flashHud}
                    wakeUi={wakeUi}
                  />
                </div>

                {/* 清屏全屏退出浮钮（仅窄屏清屏全屏态渲染） */}
                {cleanScreen && (
                  <button
                    type="button"
                    className="pv-exit-fs"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleMobileFullscreen();
                    }}
                    onDoubleClick={stopProp}
                    onPointerDown={stopProp}
                    onPointerUp={stopProp}
                    aria-label="退出全屏"
                  >
                    <Ic n="minimize" s={15} />
                    <span>退出全屏</span>
                  </button>
                )}

                {/* 窄屏清屏全屏 / 宽屏控制栏隐藏态的 2px 静默细进度线 */}
                {(!uiVis || cleanScreen) && (
                  <PlayProgress
                    clock={clock}
                    kind="mini"
                    started={started}
                    resumePos={resume.pos}
                    resumeDur={resume.dur}
                    seekToSec={seekToSec}
                    isNarrow={isNarrow}
                    flashHud={flashHud}
                    wakeUi={wakeUi}
                  />
                )}

                {/* 宽屏底部控制栏（纯 icon 为主，上一集/下一集 icon 置于倍速前，倍速与清晰度点击循环切文字） */}
                <div
                  className={"svbar" + (uiVis ? "" : " hide")}
                  onClick={stopProp}
                  onDoubleClick={stopProp}
                  onPointerDown={stopProp}
                  onPointerUp={stopProp}
                >
                  <PlayProgress
                    clock={clock}
                    kind="wide"
                    started={started}
                    resumePos={resume.pos}
                    resumeDur={resume.dur}
                    seekToSec={seekToSec}
                    isNarrow={isNarrow}
                    flashHud={flashHud}
                    wakeUi={wakeUi}
                  />
                  <div className="svrow">
                    <button
                      className="vbtn vicon"
                      onClick={togglePlay}
                      aria-label={playing ? "暂停" : "播放"}
                      title={playing ? "暂停 (Space)" : "播放 (Space)"}
                    >
                      <Ic n={playing ? "pause" : "play"} s={14} fill="currentColor" />
                    </button>
                    <PlayProgress
                      clock={clock}
                      kind="time"
                      started={started}
                      resumePos={resume.pos}
                      resumeDur={resume.dur}
                      seekToSec={seekToSec}
                      isNarrow={isNarrow}
                      flashHud={flashHud}
                      wakeUi={wakeUi}
                    />
                    <div className="svacts">
                      <button
                        className="vbtn vicon"
                        disabled={!prevEp}
                        onClick={() => jump(prevEp)}
                        aria-label="上一集"
                        title="上一集 ([)"
                      >
                        <Ic n="skip-back" s={14} />
                      </button>
                      <button
                        className="vbtn vicon"
                        disabled={!nextEp}
                        onClick={() => jump(nextEp)}
                        aria-label="下一集"
                        title="下一集 (])"
                      >
                        <Ic n="skip-forward" s={14} />
                      </button>
                      <button
                        className="vbtn vtext"
                        onClick={cycleSpeed}
                        aria-label="切换倍速"
                        title="点击循环切换倍速 (S/D)"
                      >
                        {speed}
                      </button>
                      <button
                        className="vbtn vtext"
                        onClick={cycleQuality}
                        aria-label="切换清晰度"
                        title="点击循环切换清晰度"
                      >
                        {qualityLabel}
                      </button>
                      <div className="volwrap">
                        <button
                          className="vbtn vicon"
                          onClick={() => setMuted(!muted)}
                          aria-label="静音"
                          title="静音 (M)"
                        >
                          <Ic n={muted || volume === 0 ? "volume-x" : "volume-2"} s={14} />
                        </button>
                        <input
                          type="range"
                          className="volslider"
                          aria-label="音量"
                          min={0}
                          max={1}
                          step={0.05}
                          value={muted ? 0 : volume}
                          onChange={(e) => applyVolume(Number(e.target.value))}
                        />
                      </div>
                      <button className="vbtn vicon" onClick={togglePip} aria-label="画中画" title="画中画 (P)">
                        <Ic n="picture-in-picture-2" s={14} />
                      </button>
                      <button
                        className="vbtn vicon"
                        onClick={toggleFullscreen}
                        aria-label={isFs ? "退出全屏" : "全屏"}
                        title={isFs ? "退出全屏 (F)" : "全屏 (F)"}
                      >
                        <Ic n={isFs ? "minimize" : "maximize"} s={14} />
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* 选集与信息面板（memo 隔离，播放期间零重渲染；内层 .epanel-inner 定宽防折叠挤压，0002 §2.1/§2.2） */}
          <EpisodePanel
            detail={detail}
            cur={cur}
            total={total}
            updatedEps={updatedEps}
            fav={fav}
            downloading={downloading}
            isLockedEp={isLockedEp}
            sheet={sheet}
            panelOpen={panelOpen}
            ranges={ranges}
            rangeIdx={rangeIdx}
            visibleEpisodes={visibleEpisodes}
            epGridRef={epGridRef}
            curEpBtnRef={curEpBtnRef}
            epKey={epKey}
            isNarrow={isNarrow}
            jump={jump}
            setSheet={setSheet}
            setRangeOverride={setRangeOverride}
            toggleFav={toggleFav}
            downloadCurrentEp={downloadCurrentEp}
            openDetail={openDetail}
          />
        </div>

        {/* 窄屏底部纯黑固定停靠栏（选集胶囊 + 全屏清屏按钮） */}
        {!cleanScreen && (
          <div
            className="pvdock"
            onClick={stopProp}
            onDoubleClick={stopProp}
            onPointerDown={stopProp}
            onPointerUp={stopProp}
          >
            <button type="button" className="pvdock-ep" onClick={openEpisodeSheet} aria-label="选集">
              <span>{epSummaryText}</span>
              <Ic n="chevron-up" s={16} />
            </button>
            <button
              type="button"
              className="pvdock-fs"
              onClick={toggleMobileFullscreen}
              aria-label="全屏"
            >
              <Ic n="fullscreen-box" s={22} />
            </button>
          </div>
        )}

        {/* 窄屏「更多」抽屉 */}
        <MoreSheet
          open={moreSheet}
          onClose={() => setMoreSheet(false)}
          speed={speed}
          speedOptions={speedsFor(prefs.speedStep)}
          onSelectSpeed={(nextSpeed) => {
            updateSpeed(nextSpeed);
            if (mediaRef.current) mediaRef.current.playbackRate = parseFloat(nextSpeed);
          }}
          quality={quality}
          qualityOptions={QUALITIES}
          onSelectQuality={handleSelectQuality}
          landscape={landscape}
          onSetLandscape={setLandscapeMode}
          fav={fav}
          onToggleFav={toggleFav}
          downloading={downloading}
          isLockedEp={isLockedEp}
          onDownload={downloadCurrentEp}
          onOpenDetail={openDetail}
          castState={castState}
          onOpenCast={openCastSheet}
        />

        {/* 窄屏「投屏到电视」抽屉 */}
        <CastSheet
          open={castSheet}
          onClose={() => setCastSheet(false)}
          seriesId={sid}
          source={detail?.summary.source ?? source ?? "hongguo"}
          title={detail?.summary.title ?? ""}
          cover={detail?.summary.cover ?? ""}
          ep={cur}
          link={link}
          useSoft={useSoft}
          isLockedEp={isLockedEp}
          castSupport={castSupport}
          castState={castState}
          castTarget={castTarget}
          castNotice={castNotice}
          onTriggerCast={() => {
            void handleTriggerCast();
          }}
          onCopyUrl={handleCopyCastUrl}
          tvDevices={tvDevices}
          tvLoading={tvLoading}
          activeTvDevice={activeTvDevice}
          activeTvStatus={activeTvStatus}
          onRefreshTv={() => {
            void refreshTvDevices();
          }}
          onCastToTv={(deviceId) => {
            void handleCastToTv(deviceId);
          }}
          onTvCommand={handleTvCommand}
          onStopTvCast={handleStopTvCast}
          speedOptions={speedsFor(prefs.speedStep)}
          qualityOptions={QUALITIES}
        />
      </div>
    </SiteShell>
  );
}

/** 倍速选项（步长可配：0.25/0.5/1.0） */
function speedsFor(step: number): string[] {
  if (step === 0.25) return ["0.25×", "0.5×", "0.75×", "1.0×", "1.25×", "1.5×", "1.75×", "2.0×", "3.0×", "4.0×"];
  if (step === 1) return ["1.0×", "2.0×", "3.0×", "4.0×"];
  return SPEEDS;
}
