"use client";

import { useSyncExternalStore } from "react";

/**
 * 播放页高频时钟 store（0002 计划 §2.1）：
 *  - 单独承载随时间高频变化的 position / buffered / duration / scrubSec；
 *  - onTimeUpdate / onProgress / 软解 events.time 直接写本 store，不再触发 PlayPage 顶层 setState，
 *    播放期间只有订阅本 store 的轻量进度组件随时间重渲染；
 *  - 同一 tick 内多次写入合并为一次微任务通知，避免软解高频 time 事件造成多余渲染。
 */

export interface PlayClockState {
  /** 当前播放位置（秒） */
  position: number;
  /** 已缓冲末端（秒） */
  buffered: number;
  /** 本集时长（秒；metadata 就绪后写入） */
  duration: number;
  /** 进度条拖拽中的预览位置；null = 未在拖拽 */
  scrubSec: number | null;
}

export interface PlayClock {
  /** 同步读取当前时钟快照（手势/seek 等需要即时值的场景使用，不依赖闭包过期值） */
  get: () => PlayClockState;
  /** 合并写入；值无变化时不通知 */
  set: (patch: Partial<PlayClockState>) => void;
  subscribe: (fn: () => void) => () => void;
}

export function createPlayClock(): PlayClock {
  let state: PlayClockState = { position: 0, buffered: 0, duration: 0, scrubSec: null };
  const listeners = new Set<() => void>();
  let scheduled = false;
  const flush = () => {
    scheduled = false;
    listeners.forEach((fn) => fn());
  };
  return {
    get: () => state,
    set: (patch) => {
      let changed = false;
      if (patch.position !== undefined && patch.position !== state.position) changed = true;
      else if (patch.buffered !== undefined && patch.buffered !== state.buffered) changed = true;
      else if (patch.duration !== undefined && patch.duration !== state.duration) changed = true;
      else if (patch.scrubSec !== undefined && patch.scrubSec !== state.scrubSec) changed = true;
      if (!changed) return;
      state = { ...state, ...patch };
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(flush);
      }
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

/** 订阅完整时钟快照（进度条/时间文本组件使用） */
export function usePlayClock(clock: PlayClock): PlayClockState {
  return useSyncExternalStore(clock.subscribe, clock.get, clock.get);
}

/** 秒 → mm:ss（进度显示与 HUD 共用） */
export function fmtClock(s: number): string {
  if (!Number.isFinite(s) || s < 0) return "00:00";
  const m = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  return `${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}
