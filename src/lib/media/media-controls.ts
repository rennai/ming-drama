/**
 * 播放页用得到的「播放控制面」（行为规格 docs/source-spec.md §14）。
 * 原生 `<video>` 自己就满足这个形状；浏览器解不了 HEVC 时由软解库包出同样的形状（见 soft-player.ts），
 * 播放页只跟它打交道，不关心底下是哪一种。时间单位一律是秒。
 */

export interface MediaControls {
  play(): Promise<void>;
  pause(): void;
  /** 当前播放位置（秒），可写（跳转） */
  currentTime: number;
  /** 时长（秒）；还不知道时是 0 */
  duration: number;
  playbackRate: number;
  /** 0 到 1 */
  volume: number;
  /** 软解独有：恢复被浏览器策略挂起的音频上下文并解除静音 */
  resumeAudio?(): Promise<void>;
  /** 软解独有：判断音频输出是否处于被挂起或静音状态 */
  isAudioSuspended?(): boolean;
  /** 软解独有：收掉解码线程与资源。原生 `<video>` 没有这一项 */
  destroy?(): void;
}

/** 播放过程中的事件。原生 `<video>` 用它自己的事件，软解由库的事件翻译过来，两边都落到这几个回调 */
export interface MediaEvents {
  /** 时长已知，可以定位了（软解时带上控制面：它在库内部就绪的那一刻才有，调用方此刻还接不到返回值） */
  ready?(media: MediaControls): void;
  /** 软解已经输出第一帧画面（play 事件可能更早到达） */
  firstFrame?(): void;
  time?(seconds: number): void;
  play?(): void;
  pause?(): void;
  end?(): void;
  error?(message: string): void;
  /** 浏览器策略拦截了自动有声播放并自动回退为静音 */
  autoplayMuted?(): void;
}
