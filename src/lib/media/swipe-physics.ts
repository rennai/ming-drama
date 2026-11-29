/**
 * 移动端竖向全屏翻页（抖音 / 短剧 Feed 手感）物理计算纯函数：
 *  - 有效方向 1:1 跟手，边界方向采用 iOS 渐近橡皮筋阻尼（无生硬撞墙感）
 *  - 基于最近 100ms 采样窗口计算松手瞬时速度，支持轻甩（flick）与反悔取消（change of mind）
 *  - 依据剩余距离与初速度自适应计算落位时长，承接惯性零顿挫
 */

export interface VelocitySample {
  y: number;
  t: number;
}

export interface SwipeDecisionInput {
  /** 扣除起手死区后的竖向偏移（上滑为负、下滑为正） */
  offsetY: number;
  /** 松手瞬时速度（px/ms，上滑为负、下滑为正） */
  velocityY: number;
  /** 舞台高度（px） */
  stageHeight: number;
  hasPrev: boolean;
  hasNext: boolean;
}

export interface SwipeDecision {
  action: "next" | "prev" | "snap-back";
  boundary?: "first" | "last";
}

/** 方向锁死区（px）：兼顾零粘滞起手与单击/双击防误触 */
export const SWIPE_LOCK_PX = 8;

/** 快甩判定的最小速度（px/ms）与最小位移（px） */
export const FLICK_MIN_VELOCITY = 0.42;
export const FLICK_MIN_DISTANCE = 28;

/** 反悔取消判定的反向速度阈值（px/ms） */
export const CANCEL_REVERSE_VELOCITY = 0.32;

/** 边界提示触发所需的实际拉动距离（px） */
export const BOUNDARY_HINT_PULL_PX = 44;

/**
 * 边界非线性橡皮筋阻尼（渐近趋近 maxPull，绝不出现线性截断式的「撞墙」感）
 */
export function rubberBandOffset(delta: number, maxPull = 108): number {
  if (delta === 0) return 0;
  const sign = delta > 0 ? 1 : -1;
  const abs = Math.abs(delta);
  return sign * maxPull * (1 - Math.exp(-abs / (maxPull * 2.2)));
}

/**
 * 根据拖动方向与前后集可用性计算最终屏幕位移：
 *  - 有可切目标时 1:1 跟手（上限为单屏高度，避免一次拖穿两集）
 *  - 无可切目标时应用非线性橡皮筋阻尼
 */
export function computeTrackOffset(
  rawDeltaY: number,
  stageHeight: number,
  hasPrev: boolean,
  hasNext: boolean,
): number {
  if (rawDeltaY === 0) return 0;
  const h = Math.max(stageHeight, 1);
  if (rawDeltaY < 0) {
    return hasNext ? Math.max(-h, rawDeltaY) : rubberBandOffset(rawDeltaY);
  }
  return hasPrev ? Math.min(h, rawDeltaY) : rubberBandOffset(rawDeltaY);
}

/**
 * 记录采样点并裁剪超过 110ms 的过期点（原位维护，拖动中避免多余大对象分配）
 */
export function pushVelocitySample(samples: VelocitySample[], y: number, t: number): void {
  samples.push({ y, t });
  const cutoff = t - 110;
  while (samples.length > 2 && samples[0]!.t < cutoff) {
    samples.shift();
  }
}

/**
 * 计算松手瞬时竖向速度（px/ms，上滑为负、下滑为正）。
 * 若手指在松手前停顿超过 90ms，视为静止松手（速度归 0），避免旧甩动误触发翻页。
 */
export function computeVelocity(samples: readonly VelocitySample[], now: number): number {
  if (samples.length < 2) return 0;
  const last = samples[samples.length - 1]!;
  if (now - last.t > 90) return 0;

  // 取窗口内最早的有效点（与末点时间差 ≥ 12ms），平滑抖动同时保真瞬时速度
  let first = samples[0]!;
  for (let i = samples.length - 2; i >= 0; i--) {
    const candidate = samples[i]!;
    if (last.t - candidate.t >= 12) {
      first = candidate;
      break;
    }
  }
  const dt = last.t - first.t;
  if (dt <= 0) return 0;
  return (last.y - first.y) / dt;
}

/**
 * 松手决策：翻下一集 / 翻上一集 / 回弹当前集
 */
export function decideSwipeCommit(input: SwipeDecisionInput): SwipeDecision {
  const { offsetY, velocityY, stageHeight, hasPrev, hasNext } = input;
  const h = Math.max(stageHeight, 1);
  const absOffset = Math.abs(offsetY);
  const absVel = Math.abs(velocityY);

  // 无目标边界：始终回弹，拉过阈值则标注边界类型
  if (offsetY < 0 && !hasNext) {
    return { action: "snap-back", boundary: absOffset >= BOUNDARY_HINT_PULL_PX ? "last" : undefined };
  }
  if (offsetY > 0 && !hasPrev) {
    return { action: "snap-back", boundary: absOffset >= BOUNDARY_HINT_PULL_PX ? "first" : undefined };
  }

  // 反悔取消：位移方向与松手瞬间速度方向相反且反向推力明显 → 立刻回弹当前集
  if (offsetY !== 0 && velocityY !== 0 && Math.sign(offsetY) !== Math.sign(velocityY) && absVel >= CANCEL_REVERSE_VELOCITY) {
    return { action: "snap-back" };
  }

  // 触发阈值：快甩（低位移 + 高速度）或慢拖过线（≥ 22% 屏高，最高 140px）
  const distanceThreshold = Math.min(h * 0.22, 140);
  const isFlick = absOffset >= FLICK_MIN_DISTANCE && absVel >= FLICK_MIN_VELOCITY && Math.sign(offsetY) === Math.sign(velocityY);
  const isPastThreshold = absOffset >= distanceThreshold;

  if (isFlick || isPastThreshold) {
    if (offsetY < 0 && hasNext) return { action: "next" };
    if (offsetY > 0 && hasPrev) return { action: "prev" };
  }

  return { action: "snap-back" };
}

/**
 * 依据剩余滑行距离与初速度动态计算过渡时长（ms），让快甩干脆、慢拖从容；
 * reducedMotion 为真（系统「减少动态效果」）时几乎瞬时落位（0002 §2.5）
 */
export function computeSettleDuration(
  distancePx: number,
  velocityPxMs: number,
  mode: "commit" | "snap-back",
  reducedMotion = false,
): number {
  if (reducedMotion) return 40;
  const dist = Math.max(0, Math.abs(distancePx));
  if (mode === "snap-back") {
    return Math.max(190, Math.min(290, Math.round(180 + dist * 0.28)));
  }
  // 以初速度与基准巡航速度（1.55 px/ms）的较大值估算落位时间
  const speed = Math.max(Math.abs(velocityPxMs) * 1.15, 1.55);
  const raw = Math.round(dist / speed);
  return Math.max(180, Math.min(310, raw));
}
