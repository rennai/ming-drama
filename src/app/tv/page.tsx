"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BrandMark } from "@/components/brand-mark";
import { Ic } from "@/components/icons";
import { PosterImg } from "@/components/poster-img";
import { useToast } from "@/components/providers";
import { api, withSource } from "@/lib/client";
import type { PlayLinkResponse } from "@/lib/play-link";
import type { SeriesDetail } from "@/lib/source/types";
import { canPlayHevc, pickDecoder } from "@/lib/media/hevc";
import type { MediaControls } from "@/lib/media/media-controls";
import { startSoftPlayer } from "@/lib/media/soft-player";
import { fetchEncryptedMedia, keyFromHex } from "@/lib/media/cenc";
import { discardPredecrypted, peekPredecrypted, startPredecrypt } from "@/lib/media/predecrypt";
import { usePlaySource } from "@/lib/media/use-play-source";
import type { TvCommand, TvDeviceSummary, TvPlaybackState, TvPlaybackStatus } from "@/lib/tv-cast";
import { fmtClock } from "@/app/play/[seriesId]/[ep]/_components/use-play-clock";

/**
 * 电视接收端（/tv）：
 *  - 自动注册为当前账号下的一台在线电视设备（支持改名与 4 位识别码）；
 *  - 手机端在 /play 页面点击「投屏」后下发指令，电视端直连 CDN 拉流、本机 CENC 解密与软解兜底；
 *  - 投出后手机可随时锁屏、退出或刷其他剧，电视端自主自动连播下一集并同步观看记录。
 */

const TV_ID_KEY = "mingdrama:tvDeviceId";
const TV_NAME_KEY = "mingdrama:tvDeviceName";
/** 48 字节合法 16-bit PCM 静音 WAV，用于在用户手势内真正解锁浏览器 <video> 有声自动播放 */
const SILENT_WAV_DATA_URL =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQQAAAAAAA==";

interface TvTask {
  seriesId: string;
  source: string;
  ep: number;
  startPos: number;
  quality: string;
  speed: string;
  titleHint?: string;
  coverHint?: string;
}

interface RecentHistoryItem {
  seriesId: string;
  source: string;
  title: string;
  cover: string;
  lastEp: number;
  totalEps: number;
  positionSec: number;
}

function getOrCreateDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(TV_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{6,64}$/.test(existing)) return existing;
    const rand =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
        : Math.random().toString(36).slice(2, 14);
    const id = `tv_${rand}`;
    window.localStorage.setItem(TV_ID_KEY, id);
    return id;
  } catch {
    return `tv_${Math.random().toString(36).slice(2, 14)}`;
  }
}

function readStoredDeviceName(): string {
  try {
    return window.localStorage.getItem(TV_NAME_KEY)?.trim() || "客厅电视";
  } catch {
    return "客厅电视";
  }
}

function writeStoredDeviceName(name: string): void {
  try {
    window.localStorage.setItem(TV_NAME_KEY, name);
  } catch {
    /* ignore */
  }
}

export default function TvReceiverPage() {
  const router = useRouter();
  const toast = useToast();

  const [deviceId, setDeviceId] = useState("");
  const [deviceName, setDeviceName] = useState("客厅电视");
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [pairCode, setPairCode] = useState("----");
  const [online, setOnline] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [recent, setRecent] = useState<RecentHistoryItem[]>([]);

  const [task, setTask] = useState<TvTask | null>(null);
  const [detail, setDetail] = useState<SeriesDetail | null>(null);
  const [linkState, setLinkState] = useState<{
    key: string;
    link: PlayLinkResponse | null;
    error: string;
    loading: boolean;
  }>({ key: "", link: null, error: "", loading: false });

  const [playing, setPlaying] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [positionSec, setPositionSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [autoplayMuted, setAutoplayMuted] = useState(false);
  const [soft, setSoft] = useState<"idle" | "loading" | "active" | "failed">("idle");
  const [softFallbackUrl, setSoftFallbackUrl] = useState("");
  const [softErr, setSoftErr] = useState("");
  const [osd, setOsd] = useState(true);
  const [osdPulse, setOsdPulse] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaRef = useRef<MediaControls | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const lastCmdIdRef = useRef(0);
  const appliedSrcRef = useRef<{ key: string; src: string }>({ key: "", src: "" });
  const wantPlayRef = useRef(false);
  const reportedHistPosRef = useRef(-1);
  const volumeRef = useRef({ volume: 1, muted: false, autoplayMuted: false });
  const taskRef = useRef<TvTask | null>(null);
  const detailRef = useRef<SeriesDetail | null>(null);

  useEffect(() => {
    volumeRef.current = { volume, muted, autoplayMuted };
  }, [volume, muted, autoplayMuted]);

  useEffect(() => {
    taskRef.current = task;
    detailRef.current = detail;
  }, [task, detail]);

  const taskKey = task ? `${task.source}:${task.seriesId}:${task.ep}:${task.quality}` : "";
  const activeLink = linkState.key === taskKey ? linkState.link : null;
  const linkError = linkState.key === taskKey ? linkState.error : "";
  const linkLoading = Boolean(task && (linkState.key !== taskKey || linkState.loading));

  const [nativeHevc] = useState(
    () => typeof document === "undefined" || canPlayHevc(document.createElement("video")),
  );
  const play = usePlaySource(activeLink, Boolean(task && activeLink && !linkError));
  const useSoft =
    pickDecoder(activeLink?.codec, nativeHevc) === "soft" ||
    Boolean(play.src && softFallbackUrl === play.src);

  const wakeOsd = useCallback(() => {
    setOsd(true);
    setOsdPulse((n) => n + 1);
  }, []);

  /** 用户手势内解锁 WebAudio 与 <video> 自动有声播放权限 */
  const unlockAudio = useCallback(() => {
    setAudioUnlocked(true);
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        if (!audioCtxRef.current) audioCtxRef.current = new AudioCtx();
        const ctx = audioCtxRef.current;
        if (ctx.state === "suspended") void ctx.resume().catch(() => {});
        const buf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
      }
    } catch {
      /* ignore */
    }

    const v = videoRef.current;
    if (!v) return;

    // 播放中（含原生或软解被策略静音）：同步解除静音并恢复音频上下文
    if (taskRef.current || v.srcObject || (v.getAttribute("src") && v.getAttribute("src") !== SILENT_WAV_DATA_URL)) {
      volumeRef.current.autoplayMuted = false;
      setAutoplayMuted(false);
      v.muted = muted;
      v.volume = muted ? 0 : volume;
      void mediaRef.current?.resumeAudio?.();
      if (v.paused && wantPlayRef.current) {
        const p = v.play();
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
      return;
    }

    // 待机空载态：以非静音方式播放 1 帧极短静音 WAV 解锁 <video> 权限，绝不残留 muted=true
    try {
      v.muted = false;
      v.volume = muted ? 0 : volume;
      v.src = SILENT_WAV_DATA_URL;
      const p = v.play();
      if (p && typeof p.then === "function") {
        p.then(() => {
          if (!taskRef.current && v.getAttribute("src") === SILENT_WAV_DATA_URL) {
            v.pause();
            v.removeAttribute("src");
            try {
              v.load();
            } catch {
              /* ignore */
            }
            v.muted = muted;
          }
        }).catch(() => {
          if (!taskRef.current && v.getAttribute("src") === SILENT_WAV_DATA_URL) {
            v.removeAttribute("src");
            v.muted = muted;
          }
        });
      }
    } catch {
      /* ignore */
    }
  }, [muted, volume]);

  // 监听首次用户交互（点击或遥控器按键），自动解锁浏览器声音策略
  useEffect(() => {
    if (audioUnlocked) return;
    const onInteract = () => unlockAudio();
    window.addEventListener("pointerdown", onInteract, { capture: true, once: true });
    window.addEventListener("keydown", onInteract, { capture: true, once: true });
    return () => {
      window.removeEventListener("pointerdown", onInteract, { capture: true });
      window.removeEventListener("keydown", onInteract, { capture: true });
    };
  }, [audioUnlocked, unlockAudio]);

  // 上报历史播放进度
  const reportHistoryNow = useCallback(
    (opts?: { keepalive?: boolean }) => {
      if (!task || !detail) return;
      const media = mediaRef.current;
      if (!media || !(media.duration > 0)) return;
      const pos = Math.floor(media.currentTime);
      const dur = Math.floor(media.duration);
      if (reportedHistPosRef.current === pos) return;
      reportedHistPosRef.current = pos;
      api
        .post(
          "/api/history/progress",
          {
            seriesId: task.seriesId,
            source: detail.summary.source,
            title: detail.summary.title,
            cover: detail.summary.cover,
            ep: task.ep,
            totalEps: detail.summary.totalEps,
            updatedEps: detail.summary.updatedEps,
            positionSec: pos,
            durationSec: dur,
          },
          { keepalive: opts?.keepalive },
        )
        .catch(() => {});
    },
    [task, detail],
  );

  const stopPlayback = useCallback(() => {
    reportHistoryNow();
    wantPlayRef.current = false;
    appliedSrcRef.current = { key: "", src: "" };
    volumeRef.current.autoplayMuted = false;
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.muted = muted;
      v.removeAttribute("src");
      try {
        v.load();
      } catch {
        /* ignore */
      }
    }
    setTask(null);
    setPlaying(false);
    setVideoReady(false);
    setPositionSec(0);
    setDurationSec(0);
    setSoft("idle");
    setSoftFallbackUrl("");
    setSoftErr("");
    setAutoplayMuted(false);
  }, [muted, reportHistoryNow]);

  const prevEp = useMemo(() => {
    if (!task) return null;
    const eps = detail?.episodes ?? [];
    for (let e = task.ep - 1; e >= 1; e--) {
      const found = eps.find((x) => x.ep === e);
      if (!found || !found.locked) return e;
    }
    return null;
  }, [task, detail]);

  const nextEp = useMemo(() => {
    if (!task || !detail) return null;
    for (let e = task.ep + 1; e <= detail.summary.totalEps; e++) {
      const found = detail.episodes.find((x) => x.ep === e);
      if (found && !found.locked) return e;
    }
    return null;
  }, [task, detail]);

  const jumpEpisode = useCallback(
    (targetEp: number) => {
      reportHistoryNow();
      setTask((prev) => {
        if (!prev || prev.ep === targetEp) return prev;
        return { ...prev, ep: targetEp, startPos: 0 };
      });
      setPositionSec(0);
      setDurationSec(0);
      setVideoReady(false);
      setSoft("idle");
      setSoftFallbackUrl("");
      setSoftErr("");
      wantPlayRef.current = true;
      wakeOsd();
    },
    [reportHistoryNow, wakeOsd],
  );

  // 处理来自手机端遥控命令
  const handleCommand = useCallback(
    (cmd: TvCommand) => {
      wakeOsd();
      switch (cmd.type) {
        case "load": {
          reportHistoryNow();
          wantPlayRef.current = true;
          appliedSrcRef.current = { key: "", src: "" };
          setVideoReady(false);
          setSoft("idle");
          setSoftFallbackUrl("");
          setSoftErr("");
          setPositionSec(cmd.positionSec || 0);
          setDurationSec(0);
          setTask({
            seriesId: cmd.seriesId,
            source: cmd.source || "hongguo",
            ep: Math.max(1, cmd.ep),
            startPos: Math.max(0, cmd.positionSec || 0),
            quality: cmd.quality || "auto",
            speed: cmd.speed || "1.0×",
            titleHint: cmd.title,
            coverHint: cmd.cover,
          });
          break;
        }
        case "play": {
          wantPlayRef.current = true;
          setPlaying(true);
          const media = mediaRef.current;
          if (media) {
            media.play().catch((err: unknown) => {
              const name = err && typeof err === "object" ? (err as { name?: string }).name : "";
              if (name === "NotAllowedError" && !useSoft && videoRef.current) {
                volumeRef.current.autoplayMuted = true;
                setAutoplayMuted(true);
                videoRef.current.muted = true;
                videoRef.current.play().catch(() => {
                  wantPlayRef.current = false;
                  setPlaying(false);
                });
              } else if (name !== "AbortError") {
                wantPlayRef.current = false;
                setPlaying(false);
              }
            });
          }
          break;
        }
        case "pause": {
          wantPlayRef.current = false;
          setPlaying(false);
          mediaRef.current?.pause();
          break;
        }
        case "seek": {
          const media = mediaRef.current;
          const dur = media?.duration || durationSec;
          const target = dur > 0 ? Math.max(0, Math.min(dur, cmd.positionSec)) : Math.max(0, cmd.positionSec);
          if (media && media.duration > 0) media.currentTime = target;
          setPositionSec(target);
          break;
        }
        case "speed": {
          setTask((prev) => (prev ? { ...prev, speed: cmd.speed } : prev));
          if (mediaRef.current) mediaRef.current.playbackRate = parseFloat(cmd.speed) || 1;
          break;
        }
        case "quality": {
          const curPos = mediaRef.current?.currentTime ?? positionSec;
          setTask((prev) => (prev ? { ...prev, quality: cmd.quality, startPos: curPos } : prev));
          appliedSrcRef.current = { key: "", src: "" };
          setVideoReady(false);
          setSoft("idle");
          setSoftFallbackUrl("");
          setSoftErr("");
          break;
        }
        case "volume": {
          const clamped = Math.max(0, Math.min(1, cmd.volume));
          const nextMuted = cmd.muted ?? clamped === 0;
          setVolume(clamped);
          setMuted(nextMuted);
          if (!nextMuted) {
            volumeRef.current.autoplayMuted = false;
            setAutoplayMuted(false);
            if (videoRef.current) {
              videoRef.current.muted = false;
              videoRef.current.volume = clamped;
            }
            void mediaRef.current?.resumeAudio?.();
            if (mediaRef.current?.isAudioSuspended?.()) {
              volumeRef.current.autoplayMuted = true;
              setAutoplayMuted(true);
            }
            if (videoRef.current && videoRef.current.paused && wantPlayRef.current) {
              videoRef.current.play().catch((err: unknown) => {
                const name = err && typeof err === "object" ? (err as { name?: string }).name : "";
                if (name === "NotAllowedError" && videoRef.current) {
                  volumeRef.current.autoplayMuted = true;
                  setAutoplayMuted(true);
                  videoRef.current.muted = true;
                  videoRef.current.play().catch(() => {});
                }
              });
            }
          }
          if (mediaRef.current) mediaRef.current.volume = nextMuted ? 0 : clamped;
          if (videoRef.current) {
            videoRef.current.muted = nextMuted || volumeRef.current.autoplayMuted;
            videoRef.current.volume = nextMuted || volumeRef.current.autoplayMuted ? 0 : clamped;
          }
          break;
        }
        case "stop": {
          stopPlayback();
          break;
        }
      }
    },
    [durationSec, positionSec, reportHistoryNow, stopPlayback, useSoft, wakeOsd],
  );

  const handleCommandRef = useRef(handleCommand);
  useEffect(() => {
    handleCommandRef.current = handleCommand;
  }, [handleCommand]);

  // 设备注册、SSE 订阅、心跳与断线轮询兜底
  useEffect(() => {
    const id = getOrCreateDeviceId();
    const name = readStoredDeviceName();
    let cancelled = false;
    let es: EventSource | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

    const applyIncoming = (cmd: TvCommand) => {
      if (cmd.id <= lastCmdIdRef.current) return;
      lastCmdIdRef.current = cmd.id;
      handleCommandRef.current(cmd);
    };

    const startPolling = () => {
      if (pollTimer) return;
      pollTimer = setInterval(() => {
        if (cancelled) return;
        api
          .get<{ device: TvDeviceSummary; commands: TvCommand[] }>(
            `/api/tv/devices/${encodeURIComponent(id)}?role=tv&afterId=${lastCmdIdRef.current}`,
          )
          .then((res) => {
            if (cancelled) return;
            setOnline(true);
            setPairCode(res.device.code);
            for (const c of res.commands) applyIncoming(c);
          })
          .catch(() => {
            // 若服务端重启丢失内存记录，重新注册一次
            api
              .post<{ device: TvDeviceSummary; lastCmdId: number }>("/api/tv/devices", {
                deviceId: id,
                name: readStoredDeviceName(),
              })
              .then((reg) => {
                if (cancelled) return;
                setOnline(true);
                setPairCode(reg.device.code);
                lastCmdIdRef.current = Math.max(lastCmdIdRef.current, reg.lastCmdId);
              })
              .catch(() => {
                if (!cancelled) setOnline(false);
              });
          });
      }, 2500);
    };

    const stopPolling = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const connectSse = (afterId: number) => {
      if (cancelled || typeof EventSource === "undefined") {
        startPolling();
        return;
      }
      es?.close();
      es = new EventSource(
        `/api/tv/devices/${encodeURIComponent(id)}/stream?role=tv&afterId=${afterId}`,
      );
      es.addEventListener("ready", () => {
        if (cancelled) return;
        setSseConnected(true);
        setOnline(true);
        stopPolling();
      });
      es.addEventListener("command", (ev) => {
        if (cancelled) return;
        try {
          const cmd = JSON.parse((ev as MessageEvent).data) as TvCommand;
          applyIncoming(cmd);
        } catch {
          /* ignore */
        }
      });
      es.onerror = () => {
        if (cancelled) return;
        setSseConnected(false);
        startPolling();
      };
    };

    const init = setTimeout(() => {
      setDeviceId(id);
      setDeviceName(name);
      setNameDraft(name);

      api
        .post<{ device: TvDeviceSummary; lastCmdId: number }>("/api/tv/devices", {
          deviceId: id,
          name,
        })
        .then((res) => {
          if (cancelled) return;
          setPairCode(res.device.code);
          setOnline(true);
          lastCmdIdRef.current = res.lastCmdId;
          connectSse(res.lastCmdId);
        })
        .catch(() => {
          if (!cancelled) setOnline(false);
        });

      api
        .get<{ items: RecentHistoryItem[] }>("/api/history")
        .then((h) => {
          if (!cancelled) setRecent(h.items.slice(0, 3));
        })
        .catch(() => {});

      heartbeatTimer = setInterval(() => {
        api
          .patch<{ device: TvDeviceSummary }>(`/api/tv/devices/${encodeURIComponent(id)}`, {
            name: readStoredDeviceName(),
          })
          .then((res) => {
            if (!cancelled) {
              setOnline(true);
              setPairCode(res.device.code);
            }
          })
          .catch(() => {});
      }, 15_000);
    }, 0);

    const onHide = () => {
      fetch(`/api/tv/devices/${encodeURIComponent(id)}`, {
        method: "DELETE",
        keepalive: true,
      }).catch(() => {});
    };
    window.addEventListener("pagehide", onHide);

    return () => {
      cancelled = true;
      clearTimeout(init);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      stopPolling();
      es?.close();
      window.removeEventListener("pagehide", onHide);
      onHide();
      discardPredecrypted();
    };
  }, []);

  // 拉取当前剧详情
  useEffect(() => {
    if (!task) return;
    let cancelled = false;
    api
      .get<SeriesDetail>(withSource(`/api/series/${task.seriesId}`, task.source))
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [task?.seriesId, task?.source]); // eslint-disable-line react-hooks/exhaustive-deps

  // 拉取当前集取链
  useEffect(() => {
    if (!task) return;
    const key = `${task.source}:${task.seriesId}:${task.ep}:${task.quality}`;
    let cancelled = false;
    const t = setTimeout(() => {
      setLinkState({ key, link: null, error: "", loading: true });
      api
        .post<PlayLinkResponse>(withSource(`/api/series/${task.seriesId}/link`, task.source), {
          ep: task.ep,
          quality: task.quality,
          nativeHevc,
        })
        .then((r) => {
          if (cancelled) return;
          if (r.unplayable) {
            setLinkState({
              key,
              link: null,
              error: r.unplayableReason ?? "该集无法在浏览器播放",
              loading: false,
            });
            return;
          }
          setLinkState({ key, link: r, error: "", loading: false });
        })
        .catch((e) => {
          if (cancelled) return;
          setLinkState({
            key,
            link: null,
            error: e instanceof Error ? e.message : "取链失败",
            loading: false,
          });
        });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [task?.seriesId, task?.source, task?.ep, task?.quality, nativeHevc]); // eslint-disable-line react-hooks/exhaustive-deps

  // 加密流下一集后台预解密
  useEffect(() => {
    if (!task || !playing || !videoReady || !nextEp) return;
    const t = setTimeout(() => {
      api
        .post<PlayLinkResponse>(withSource(`/api/series/${task.seriesId}/link`, task.source), {
          ep: nextEp,
          quality: task.quality,
          nativeHevc,
        })
        .then((r) => {
          if (!r.encrypted || !r.key || r.unplayable) return;
          const k = keyFromHex(r.key);
          if (!k || peekPredecrypted(r.url)) return;
          startPredecrypt(r.url, k, (url, key, signal) =>
            fetchEncryptedMedia(url, key, { signal, backupUrl: r.backupUrl }),
          );
        })
        .catch(() => {});
    }, 1500);
    return () => clearTimeout(t);
  }, [task, playing, videoReady, nextEp, nativeHevc]);

  const attemptNativePlay = useCallback((video: HTMLVideoElement) => {
    if (!wantPlayRef.current) return;
    const { volume: v, muted: m, autoplayMuted: am } = volumeRef.current;
    video.muted = m || am;
    video.volume = m || am ? 0 : v;
    const p = video.play();
    if (!p || typeof p.then !== "function") return;
    p.then(() => {
      setAudioUnlocked(true);
    }).catch((err: unknown) => {
      const name = err && typeof err === "object" ? (err as { name?: string }).name : "";
      if (name === "AbortError") return;
      if (name === "NotAllowedError" && !video.muted) {
        volumeRef.current.autoplayMuted = true;
        setAutoplayMuted(true);
        video.muted = true;
        video.play().catch(() => {
          wantPlayRef.current = false;
          setPlaying(false);
        });
        return;
      }
      wantPlayRef.current = false;
      setPlaying(false);
    });
  }, []);

  const nativeVideoSrc = !useSoft && task && !linkError && play.src ? play.src : "";

  // 原生 <video> 切源起播
  useEffect(() => {
    const video = videoRef.current;
    if (!video || useSoft) return;
    mediaRef.current = video;

    if (!nativeVideoSrc) {
      if (appliedSrcRef.current.src) {
        appliedSrcRef.current = { key: taskKey, src: "" };
        video.pause();
        video.removeAttribute("src");
        try {
          video.load();
        } catch {
          /* ignore */
        }
      }
      return;
    }

    const prev = appliedSrcRef.current;
    if (prev.key !== taskKey || prev.src !== nativeVideoSrc) {
      if (video.srcObject) video.srcObject = null;
      appliedSrcRef.current = { key: taskKey, src: nativeVideoSrc };
      video.src = nativeVideoSrc;
      video.playbackRate = parseFloat(task?.speed ?? "1.0×") || 1;
      try {
        video.load();
      } catch {
        /* ignore */
      }
    }

    if (wantPlayRef.current) {
      attemptNativePlay(video);
    }
  }, [taskKey, task?.speed, useSoft, nativeVideoSrc, attemptNativePlay]);

  // 软解播放器兜底
  const latestRef = useRef({
    onEnded: () => {},
    onReady: (_m: MediaControls | null) => {},
  });

  const handleEnded = useCallback(() => {
    setPlaying(false);
    if (nextEp) {
      jumpEpisode(nextEp);
    } else {
      wantPlayRef.current = false;
      toast("已经是最后一集");
    }
  }, [nextEp, jumpEpisode, toast]);

  const handleMediaReady = useCallback(
    (media: MediaControls | null) => {
      if (!media) return;
      const dur = media.duration || 0;
      setDurationSec(dur);
      const startPos = taskRef.current?.startPos ?? 0;
      if (startPos > 2 && (!dur || startPos < dur - 2)) {
        media.currentTime = startPos;
        setPositionSec(startPos);
      }
      const { volume: v, muted: m, autoplayMuted: am } = volumeRef.current;
      media.volume = m || am ? 0 : v;
      media.playbackRate = parseFloat(taskRef.current?.speed ?? "1.0×") || 1;
    },
    [],
  );

  useEffect(() => {
    latestRef.current = { onEnded: handleEnded, onReady: handleMediaReady };
  }, [handleEnded, handleMediaReady]);

  useEffect(() => {
    if (!useSoft || !play.src || !task) return;
    const video = videoRef.current;
    if (!video) return;
    if (appliedSrcRef.current.src) {
      appliedSrcRef.current = { key: taskKey, src: "" };
      video.pause();
      video.removeAttribute("src");
    }
    let disposed = false;
    const controller = new AbortController();
    let engine: MediaControls | null = null;
    const t = setTimeout(() => {
      setSoft("loading");
      setSoftErr("");
      (async () => {
        try {
          const file: Blob =
            play.file ??
            (await fetch(play.src, {
              signal: controller.signal,
              referrerPolicy: "no-referrer",
              credentials: "omit",
            }).then((r) => {
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              return r.blob();
            }));
          if (disposed) return;
          const { volume: curVol, muted: curMuted, autoplayMuted: curAm } = volumeRef.current;
          video.muted = curMuted || curAm;
          video.volume = curMuted || curAm ? 0 : curVol;
          const controls = await startSoftPlayer({
            video,
            file,
            wasmBaseUrl: `${window.location.origin}/software/avplayer`,
            signal: controller.signal,
            events: {
              ready: (media) => {
                if (!disposed) latestRef.current.onReady(media);
              },
              time: (sec) => {
                if (!disposed) setPositionSec(sec);
              },
              play: () => {
                if (!disposed) {
                  setPlaying(true);
                  setVideoReady(true);
                }
              },
              pause: () => {
                if (!disposed) setPlaying(false);
              },
              end: () => {
                if (!disposed) latestRef.current.onEnded();
              },
              error: (msg) => {
                if (!disposed) {
                  setSoft("failed");
                  setSoftErr(`解码失败：${msg}`);
                }
              },
              autoplayMuted: () => {
                if (!disposed) {
                  volumeRef.current.autoplayMuted = true;
                  setAutoplayMuted(true);
                }
              },
            },
          });
          if (disposed) {
            controls.destroy?.();
            return;
          }
          engine = controls;
          mediaRef.current = controls;
          setSoft("active");
          setVideoReady(true);
          if (wantPlayRef.current) {
            controls
              .play()
              .then(() => {
                if (!disposed && controls.isAudioSuspended?.() && !volumeRef.current.muted) {
                  volumeRef.current.autoplayMuted = true;
                  setAutoplayMuted(true);
                }
              })
              .catch(() => {
                setPlaying(false);
              });
          }
        } catch (err) {
          if (disposed) return;
          setSoft("failed");
          setSoftErr(`软解启动失败：${err instanceof Error ? err.message : String(err)}`);
        }
      })();
    }, 0);
    return () => {
      disposed = true;
      clearTimeout(t);
      controller.abort();
      if (mediaRef.current === engine) mediaRef.current = null;
      engine?.destroy?.();
    };
  }, [taskKey, useSoft, play.src, play.file]); // eslint-disable-line react-hooks/exhaustive-deps

  // 同步倍速与音量
  useEffect(() => {
    const media = mediaRef.current;
    if (!media || !task) return;
    media.playbackRate = parseFloat(task.speed) || 1;
  }, [task?.speed, task]);

  useEffect(() => {
    const media = mediaRef.current;
    const effMuted = muted || autoplayMuted;
    if (media) media.volume = effMuted ? 0 : volume;
    if (videoRef.current) {
      videoRef.current.muted = effMuted;
      videoRef.current.volume = effMuted ? 0 : volume;
    }
  }, [volume, muted, autoplayMuted]);

  // 进度上报历史（5s + pagehide）
  useEffect(() => {
    if (!task || !detail) return;
    reportedHistPosRef.current = -1;
    const t = setInterval(() => reportHistoryNow(), 5000);
    const onHide = () => reportHistoryNow({ keepalive: true });
    window.addEventListener("pagehide", onHide);
    return () => {
      clearInterval(t);
      window.removeEventListener("pagehide", onHide);
      reportHistoryNow();
    };
  }, [task, detail, reportHistoryNow]);

  // 向遥控端实时同步播放状态
  const errMsg = linkError || play.error || softErr || "";
  const tvState: TvPlaybackState = !task
    ? "idle"
    : errMsg
      ? "error"
      : linkLoading || play.progress !== null || soft === "loading" || !videoReady
        ? "loading"
        : playing
          ? "playing"
          : "paused";

  const statusSnapshot = useMemo<TvPlaybackStatus | null>(() => {
    if (!task) return null;
    return {
      seriesId: task.seriesId,
      source: detail?.summary.source ?? task.source,
      title: detail?.summary.title ?? task.titleHint ?? "",
      cover: detail?.summary.cover ?? task.coverHint ?? "",
      ep: task.ep,
      totalEps: detail?.summary.totalEps ?? 0,
      updatedEps: detail?.summary.updatedEps ?? 0,
      playing,
      positionSec: Math.floor(positionSec),
      durationSec: Math.floor(durationSec),
      speed: task.speed,
      quality: task.quality,
      volume,
      muted: muted || autoplayMuted,
      autoplayMuted,
      state: tvState,
      ...(errMsg ? { errorMsg: errMsg } : {}),
    };
  }, [task, detail, playing, positionSec, durationSec, volume, muted, autoplayMuted, tvState, errMsg]);

  const statusSnapshotRef = useRef<TvPlaybackStatus | null>(null);
  useEffect(() => {
    statusSnapshotRef.current = statusSnapshot;
  }, [statusSnapshot]);

  // 状态关键变更立即上报；播放中每秒节流同步一次位置
  useEffect(() => {
    if (!deviceId) return;
    api
      .patch(`/api/tv/devices/${encodeURIComponent(deviceId)}`, {
        status: statusSnapshot,
      })
      .catch(() => {});
  // statusSnapshot 每秒随进度变动，刻意不入 deps：只随关键变更立即上报，位置由下方每秒节流上报
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    deviceId,
    task?.seriesId,
    task?.ep,
    task?.quality,
    task?.speed,
    detail?.summary.title,
    playing,
    durationSec,
    volume,
    muted,
    autoplayMuted,
    tvState,
    errMsg,
  ]);

  useEffect(() => {
    if (!deviceId || !task || !playing) return;
    const t = setInterval(() => {
      if (!statusSnapshotRef.current) return;
      api
        .patch(`/api/tv/devices/${encodeURIComponent(deviceId)}`, {
          status: statusSnapshotRef.current,
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(t);
  }, [deviceId, task, playing]);

  // OSD 4s 自动隐藏
  useEffect(() => {
    if (!task || !playing || !osd || errMsg || autoplayMuted) return;
    const t = setTimeout(() => setOsd(false), 4000);
    return () => clearTimeout(t);
  }, [task, playing, osd, osdPulse, errMsg, autoplayMuted]);

  // 电视遥控器键盘映射
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      if (!taskRef.current) {
        if (e.key === "Enter" || e.key === " ") {
          unlockAudio();
        }
        return;
      }
      wakeOsd();
      const media = mediaRef.current;
      switch (e.key) {
        case "Enter":
        case " ":
        case "MediaPlayPause": {
          e.preventDefault();
          if (autoplayMuted) {
            unlockAudio();
            return;
          }
          if (playing) {
            wantPlayRef.current = false;
            setPlaying(false);
            media?.pause();
          } else {
            wantPlayRef.current = true;
            setPlaying(true);
            media?.play().catch(() => {});
          }
          break;
        }
        case "ArrowLeft": {
          e.preventDefault();
          if (media && media.duration > 0) {
            const t = Math.max(0, media.currentTime - 10);
            media.currentTime = t;
            setPositionSec(t);
          }
          break;
        }
        case "ArrowRight": {
          e.preventDefault();
          if (media && media.duration > 0) {
            const t = Math.min(media.duration, media.currentTime + 10);
            media.currentTime = t;
            setPositionSec(t);
          }
          break;
        }
        case "ArrowUp": {
          e.preventDefault();
          if (prevEp) jumpEpisode(prevEp);
          break;
        }
        case "ArrowDown": {
          e.preventDefault();
          if (nextEp) jumpEpisode(nextEp);
          break;
        }
        case "Escape":
        case "Backspace": {
          e.preventDefault();
          stopPlayback();
          break;
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [autoplayMuted, jumpEpisode, nextEp, playing, prevEp, stopPlayback, unlockAudio, wakeOsd]);

  const saveDeviceName = () => {
    const trimmed = nameDraft.trim().slice(0, 32) || "客厅电视";
    setDeviceName(trimmed);
    setNameDraft(trimmed);
    writeStoredDeviceName(trimmed);
    setEditingName(false);
    if (!deviceId) return;
    api
      .patch(`/api/tv/devices/${encodeURIComponent(deviceId)}`, { name: trimmed })
      .then(() => toast("电视名称已更新"))
      .catch(() => {});
  };

  const startLocalSeries = (item: RecentHistoryItem) => {
    unlockAudio();
    wantPlayRef.current = true;
    setTask({
      seriesId: item.seriesId,
      source: item.source || "hongguo",
      ep: Math.max(1, item.lastEp),
      startPos: Math.max(0, item.positionSec || 0),
      quality: "auto",
      speed: "1.0×",
      titleHint: item.title,
      coverHint: item.cover,
    });
  };

  const pct = durationSec > 0 ? Math.min(100, Math.max(0, (positionSec / durationSec) * 100)) : 0;

  return (
    <div
      className="tvpage"
      onMouseMove={wakeOsd}
      onClick={() => {
        if (task) {
          wakeOsd();
          if (autoplayMuted) unlockAudio();
        }
      }}
    >
      {/* 常驻复用的大屏 <video> 节点（待机态隐藏，收到投屏即无缝起播） */}
      <video
        ref={(el) => {
          videoRef.current = el;
          if (!useSoft) mediaRef.current = el;
          if (el) (el as HTMLVideoElement & { referrerPolicy?: string }).referrerPolicy = "no-referrer";
        }}
        className="tvvideo"
        playsInline
        preload="metadata"
        style={{
          opacity: task && videoReady && !errMsg ? 1 : 0,
          pointerEvents: task ? "auto" : "none",
        }}
        onLoadedMetadata={
          useSoft
            ? undefined
            : () => {
                if (!appliedSrcRef.current.src) return;
                const v = videoRef.current;
                handleMediaReady(v);
                if (v && wantPlayRef.current) attemptNativePlay(v);
              }
        }
        onLoadedData={
          useSoft
            ? undefined
            : () => {
                if (appliedSrcRef.current.src) setVideoReady(true);
              }
        }
        onCanPlay={
          useSoft
            ? undefined
            : () => {
                if (!appliedSrcRef.current.src) return;
                const v = videoRef.current;
                if (v && v.paused && wantPlayRef.current) attemptNativePlay(v);
              }
        }
        onTimeUpdate={
          useSoft
            ? undefined
            : (e) => {
                if (appliedSrcRef.current.src) setPositionSec(e.currentTarget.currentTime);
              }
        }
        onPlay={
          useSoft
            ? undefined
            : () => {
                if (appliedSrcRef.current.src) setPlaying(true);
              }
        }
        onPlaying={
          useSoft
            ? undefined
            : () => {
                if (appliedSrcRef.current.src) {
                  setPlaying(true);
                  setVideoReady(true);
                }
              }
        }
        onPause={
          useSoft
            ? undefined
            : () => {
                if (appliedSrcRef.current.src) setPlaying(false);
              }
        }
        onEnded={
          useSoft
            ? undefined
            : () => {
                if (appliedSrcRef.current.src) handleEnded();
              }
        }
        onError={
          useSoft
            ? undefined
            : () => {
                if (!appliedSrcRef.current.src) return;
                if (activeLink?.codec === "hevc" && !useSoft && play.src) {
                  setSoftFallbackUrl(play.src);
                } else {
                  setSoftErr("播放失败，请在手机端尝试切换清晰度");
                }
              }
        }
      />

      {!task ? (
        /* 待机配对屏 */
        <div className="tvidle">
          <div className="tvidle-top">
            <div className="tvbrand">
              <BrandMark h={24} />
              <span>
                Ming<i>Drama</i> TV
              </span>
            </div>
            <button type="button" className="tvback-home" onClick={() => router.push("/")}>
              <Ic n="house" s={16} /> 返回主页
            </button>
          </div>

          <div className="tvcard" data-testid="tv-standby-card">
            <div className="tvstatus-row">
              <span className={"tvdot" + (online ? " on" : "")} />
              <span>
                {online ? (sseConnected ? "已连接 · 等待手机投屏" : "在线待命 · 等待手机投屏") : "正在连接服务器…"}
              </span>
            </div>

            {editingName ? (
              <div className="tvname-edit">
                <input
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  maxLength={32}
                  aria-label="电视名称"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") saveDeviceName();
                  }}
                />
                <button type="button" className="btn pri" onClick={saveDeviceName}>
                  保存
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="tvname-btn"
                onClick={() => {
                  setNameDraft(deviceName);
                  setEditingName(true);
                }}
              >
                <span>{deviceName}</span>
                <span className="tvname-sub">点击修改名称</span>
              </button>
            )}

            <div className="tvcode-box">
              <div className="tvcode-lab">设备识别码</div>
              <div className="tvcode" data-testid="tv-pair-code">
                {pairCode}
              </div>
            </div>

            <div className="tvguide">
              在手机打开 MingDrama 任意剧集播放页 → 点击右上角 <b>投屏</b> 图标 → 选择「{deviceName}」即可开始播放，手机可随时锁屏或切出页面。
            </div>

            <div className="tvunlock-row">
              <button
                type="button"
                className={"tvunlock-btn" + (audioUnlocked ? " ok" : "")}
                onClick={unlockAudio}
              >
                <Ic n={audioUnlocked ? "check" : "volume-2"} s={16} />
                <span>{audioUnlocked ? "已启用有声自动播放" : "点击授权有声自动播放（推荐）"}</span>
              </button>
            </div>
          </div>

          {recent.length > 0 && (
            <div className="tvrecent">
              <div className="tvrecent-hd">最近观看（遥控器或鼠标点击可直接在电视续播）</div>
              <div className="tvrecent-grid">
                {recent.map((it) => (
                  <button
                    key={`${it.source}:${it.seriesId}`}
                    type="button"
                    className="tvrecent-card"
                    onClick={() => startLocalSeries(it)}
                  >
                    <PosterImg src={it.cover} alt={it.title} />
                    <div className="tvrecent-meta">
                      <b>{it.title}</b>
                      <span>
                        续播第 {it.lastEp} 集{it.totalEps ? ` / 共 ${it.totalEps} 集` : ""}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* 大屏播放舞台 */
        <div className="tvstage" data-testid="tv-stage">
          {!videoReady && (detail?.summary.cover || task.coverHint) && (
            <div
              className="tvbackdrop"
              style={{
                backgroundImage: `url('${detail?.summary.cover ?? task.coverHint ?? ""}')`,
              }}
            />
          )}

          {autoplayMuted && !errMsg && (
            <button type="button" className="tvmute-banner" onClick={unlockAudio}>
              <Ic n="volume-x" s={18} />
              <span>浏览器限制自动有声播放，请按遥控器确定键或点击此处开启声音</span>
            </button>
          )}

          {(tvState === "loading" || play.progress !== null) && !errMsg && (
            <div className="tvloading">
              <b>
                {play.progress !== null
                  ? `正在本机解密 ${play.progress}%`
                  : soft === "loading"
                    ? "正在加载软解解码器…"
                    : `正在加载第 ${task.ep} 集…`}
              </b>
              <span>{detail?.summary.title ?? task.titleHint ?? ""}</span>
            </div>
          )}

          {errMsg && (
            <div className="tverror">
              <Ic n="lock" s={38} />
              <b>第 {task.ep} 集暂时无法播放</b>
              <span>{errMsg}</span>
              <div className="tverror-acts">
                {nextEp && (
                  <button type="button" className="btn pri" onClick={() => jumpEpisode(nextEp)}>
                    播放下一集（第 {nextEp} 集）
                  </button>
                )}
                <button type="button" className="btn" onClick={stopPlayback}>
                  返回待机屏
                </button>
              </div>
            </div>
          )}

          <div
            className={"tvosd-top" + (osd || !playing || errMsg ? "" : " hide")}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="tvosd-title" data-testid="tv-playing-title">
              <b>{detail?.summary.title ?? task.titleHint ?? "正在播放"}</b>
              <span>
                第 {task.ep} 集{detail?.summary.totalEps ? ` / 共 ${detail.summary.totalEps} 集` : ""}
              </span>
            </div>
            <div className="tvosd-badges">
              <span>{task.speed}</span>
              <span>{task.quality === "auto" ? "自动" : task.quality}</span>
              <button type="button" className="tvosd-stop" onClick={stopPlayback}>
                退出播放
              </button>
            </div>
          </div>

          <div
            className={"tvosd-foot" + (osd || !playing || errMsg ? "" : " hide")}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="tvprog">
              <i style={{ width: `${pct}%` }} />
            </div>
            <div className="tvosd-row">
              <span>
                {fmtClock(positionSec)} / {durationSec > 0 ? fmtClock(durationSec) : "--:--"}
              </span>
              <span className="tvosd-hint">
                空格/确定 播停 · 左右 快退/快进 · 上下 换集 · 返回键 退出
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
