import { describe, expect, it } from "vitest";
import {
  computeSettleDuration,
  computeTrackOffset,
  computeVelocity,
  decideSwipeCommit,
  pushVelocitySample,
  rubberBandOffset,
  type VelocitySample,
} from "@/lib/media/swipe-physics";

describe("swipe-physics", () => {
  it("边界橡皮筋阻尼单调递增且渐近有界、不生硬截断", () => {
    const a = rubberBandOffset(-50);
    const b = rubberBandOffset(-150);
    const c = rubberBandOffset(-600);
    expect(a).toBeLessThan(0);
    expect(b).toBeLessThan(a);
    expect(c).toBeLessThan(b);
    expect(Math.abs(c)).toBeLessThan(108);
    expect(rubberBandOffset(0)).toBe(0);
    expect(rubberBandOffset(120)).toBeGreaterThan(0);
  });

  it("有效方向 1:1 跟手，无目标方向自动走阻尼", () => {
    expect(computeTrackOffset(-210, 800, true, true)).toBe(-210);
    expect(computeTrackOffset(180, 800, true, true)).toBe(180);
    // 超过单屏高度时夹住不拖穿两集
    expect(computeTrackOffset(-950, 800, true, true)).toBe(-800);
    // 无下一集时上滑走阻尼，远小于实际手指位移
    const blocked = computeTrackOffset(-210, 800, true, false);
    expect(blocked).toBeLessThan(0);
    expect(Math.abs(blocked)).toBeLessThan(80);
  });

  it("速度追踪器准确捕获松手瞬时速度，停顿后归零", () => {
    const samples: VelocitySample[] = [];
    pushVelocitySample(samples, 500, 1000);
    pushVelocitySample(samples, 460, 1020);
    pushVelocitySample(samples, 400, 1040);
    // 最后 20ms 加速到 -60px / 20ms = -3.0 px/ms，能敏锐反映松手瞬间的真实甩力
    const vy = computeVelocity(samples, 1045);
    expect(vy).toBeCloseTo(-3.0, 1);

    // 手指停顿超过 90ms 后松手，速度应归零防止误翻页
    expect(computeVelocity(samples, 1180)).toBe(0);
  });

  it("支持轻甩切集、慢拖过线切集、未过线回弹", () => {
    // 轻甩：只划了 40px 但速度很快 → 切下一集
    expect(
      decideSwipeCommit({ offsetY: -40, velocityY: -0.9, stageHeight: 800, hasPrev: true, hasNext: true }),
    ).toEqual({ action: "next" });

    // 慢拖过线：速度为 0 但拖了 180px（> 140px）→ 切下一集
    expect(
      decideSwipeCommit({ offsetY: -180, velocityY: 0, stageHeight: 800, hasPrev: true, hasNext: true }),
    ).toEqual({ action: "next" });

    // 下滑切上一集
    expect(
      decideSwipeCommit({ offsetY: 160, velocityY: 0.1, stageHeight: 800, hasPrev: true, hasNext: true }),
    ).toEqual({ action: "prev" });

    // 慢拖未过线 → 回弹
    expect(
      decideSwipeCommit({ offsetY: -70, velocityY: -0.1, stageHeight: 800, hasPrev: true, hasNext: true }),
    ).toEqual({ action: "snap-back" });
  });

  it("反悔手势（上拖后松手前快速往回推）立即回弹不误切", () => {
    expect(
      decideSwipeCommit({ offsetY: -220, velocityY: 0.65, stageHeight: 800, hasPrev: true, hasNext: true }),
    ).toEqual({ action: "snap-back" });
  });

  it("第一集/最后一集边界不切集并返回边界提示类型", () => {
    expect(
      decideSwipeCommit({ offsetY: -60, velocityY: -0.8, stageHeight: 800, hasPrev: true, hasNext: false }),
    ).toEqual({ action: "snap-back", boundary: "last" });

    expect(
      decideSwipeCommit({ offsetY: 60, velocityY: 0.8, stageHeight: 800, hasPrev: false, hasNext: true }),
    ).toEqual({ action: "snap-back", boundary: "first" });

    // 轻微碰触边界不弹边界提示
    expect(
      decideSwipeCommit({ offsetY: -20, velocityY: -0.1, stageHeight: 800, hasPrev: true, hasNext: false }),
    ).toEqual({ action: "snap-back", boundary: undefined });
  });

  it("落位时长随甩动速度加快而缩短并落在舒适区间", () => {
    const slow = computeSettleDuration(600, 0.2, "commit");
    const fast = computeSettleDuration(600, 3.0, "commit");
    expect(fast).toBeLessThan(slow);
    expect(fast).toBeGreaterThanOrEqual(180);
    expect(slow).toBeLessThanOrEqual(310);

    // reducedMotion：系统减少动态效果时几乎瞬时落位，与常规时长无关
    expect(computeSettleDuration(600, 3.0, "commit", true)).toBe(40);
    expect(computeSettleDuration(40, 0, "snap-back", true)).toBe(40);
    const snapSmall = computeSettleDuration(40, 0, "snap-back");
    const snapBig = computeSettleDuration(260, 0, "snap-back");
    expect(snapBig).toBeGreaterThan(snapSmall);
    expect(snapSmall).toBeGreaterThanOrEqual(190);
    expect(snapBig).toBeLessThanOrEqual(290);
  });
});
