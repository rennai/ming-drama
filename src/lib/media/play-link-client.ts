"use client";

import { api, withSource } from "@/lib/client";
import type { PlayLinkResponse } from "@/lib/play-link";
import { seriesPrefKey } from "@/lib/series-play-prefs";
import { canPlayHevc } from "./hevc";

const PRELOAD_TTL_MS = 8 * 60_000;
// 外部服务首次启动最多等 120 秒，给取链和响应传输留出余量。
const LINK_TIMEOUT_MS = 130_000;
const cache = new Map<string, { link: PlayLinkResponse; ts: number }>();
const requests = new Map<string, Promise<PlayLinkResponse>>();

// 导航可能慢于接口。连同快速失败的结果一起交给播放页，避免无意中重发一次。
let opening: { key: string; promise: Promise<PlayLinkResponse>; ts: number } | undefined;

export function readPreload(key: string): PlayLinkResponse | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > PRELOAD_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return hit.link;
}

export function requestPlayLink(
  sid: string,
  ep: number,
  quality: string,
  source: string | undefined,
  nativeHevc: boolean,
  refresh = false,
): Promise<PlayLinkResponse> {
  const key = `${seriesPrefKey(sid, source)}:${ep}:${quality}`;
  if (opening?.key === key) {
    const pending = opening;
    opening = undefined;
    if (!refresh && Date.now() - pending.ts < 30_000) return pending.promise;
  }
  if (!refresh) {
    const pending = requests.get(key);
    if (pending) return pending;
    const cached = readPreload(key);
    if (cached) return Promise.resolve(cached);
  } else {
    cache.delete(key);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LINK_TIMEOUT_MS);
  const promise = api
    .post<PlayLinkResponse>(
      withSource(`/api/series/${sid}/link`, source),
      { ep, quality, nativeHevc, ...(refresh ? { refresh: true } : {}) },
      { signal: controller.signal },
    )
    .then((link) => {
      if (requests.get(key) === promise && !link.unplayable && link.url) {
        if (cache.size >= 16) {
          const oldest = cache.keys().next().value;
          if (oldest) cache.delete(oldest);
        }
        cache.set(key, { link, ts: Date.now() });
      }
      return link;
    })
    .catch((error: unknown) => {
      if (controller.signal.aborted) throw new Error("获取播放地址超时，请重试");
      throw error;
    })
    .finally(() => {
      clearTimeout(timer);
      if (requests.get(key) === promise) requests.delete(key);
    });
  requests.set(key, promise);
  return promise;
}

export function preparePlayLink(sid: string, ep: number, quality: string, source?: string) {
  const key = `${seriesPrefKey(sid, source)}:${ep}:${quality}`;
  const nativeHevc = canPlayHevc(document.createElement("video"));
  // 一次新的点击只复用在途请求和成功缓存，不接手上一次取消导航留下的错误。
  opening = undefined;
  const promise = requestPlayLink(sid, ep, quality, source, nativeHevc);
  opening = { key, promise, ts: Date.now() };
  // 页面的接手晚于请求发起；即使用户取消导航也不能产生未处理的拒绝。
  void promise.catch(() => {});
}
