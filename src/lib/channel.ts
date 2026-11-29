import type { ChannelDef } from "./source/types";

export interface ChannelLike {
  id: string;
  label: string;
}

export interface HomeTab {
  /** Tab 唯一标识（同时作为 /api/catalog?category= 参数） */
  id: string;
  label: string;
}

export interface SourceChannelsLike {
  id?: string;
  channels?: readonly ChannelDef[];
  categories?: readonly string[];
}

/**
 * 默认频道优先级：AI > 漫剧 > 真人 > 接口回传的第一个。
 * 同时兼容 id（ai-drama / comic-drama / real-drama）与 label 匹配。
 */
const DEFAULT_CHANNEL_MATCHERS: Array<(ch: ChannelLike) => boolean> = [
  (ch) => ch.id === "ai-drama" || /\bai\b/i.test(ch.label),
  (ch) => ch.id === "comic-drama" || ch.label.includes("漫剧"),
  (ch) => ch.id === "real-drama" || ch.label.includes("真人"),
];

export function pickDefaultChannel<T extends ChannelLike>(channels: readonly T[]): T | null {
  if (channels.length === 0) return null;
  for (const match of DEFAULT_CHANNEL_MATCHERS) {
    const hit = channels.find(match);
    if (hit) return hit;
  }
  return channels[0]!;
}

/** 首页元信息接口异常时的静态兜底 Tab（保持原有展示顺序） */
export const FALLBACK_HOME_TABS: readonly HomeTab[] = [
  { id: "real-drama", label: "真人" },
  { id: "new-drama", label: "最新" },
  { id: "comic-drama", label: "漫剧" },
  { id: "ai-drama", label: "AI" },
];

/**
 * 由 /api/catalog/meta 返回的默认来源构造首页「热播短剧」Tab 与默认选中项：
 *  - 保持接口回传的频道展示顺序（剔除「榜单」容器层）
 *  - 若该来源「榜单」下含「新剧榜」（new-drama），在次位保留「最新」Tab（沿用 真人/最新/漫剧/AI 排布）
 *  - 若该来源无频道层（扁平来源），取其 categories
 *  - 默认选中仅在内容频道中按 AI > 漫剧 > 真人 > 接口首项 选取，不被「最新」抢占
 */
export function resolveHomeTabs(source: SourceChannelsLike | null | undefined): {
  tabs: HomeTab[];
  defaultTab: string;
} {
  if (!source) {
    const tabs = [...FALLBACK_HOME_TABS];
    const content = tabs.filter((t) => t.id !== "new-drama");
    const def = pickDefaultChannel(content) ?? tabs[0]!;
    return { tabs, defaultTab: def.id };
  }

  const rawChannels = source.channels ?? [];
  if (rawChannels.length > 0) {
    const contentChannels: HomeTab[] = rawChannels
      .filter((c) => c.id !== "rank")
      .map((c) => ({ id: c.id, label: c.label }));
    const rankCh = rawChannels.find((c) => c.id === "rank");
    const hasNewBoard = Boolean(rankCh?.subOptions?.some((o) => o.id === "new-drama"));

    const tabs = [...contentChannels];
    if (hasNewBoard && !tabs.some((t) => t.id === "new-drama")) {
      const insertAt = tabs.length > 0 ? 1 : 0;
      tabs.splice(insertAt, 0, { id: "new-drama", label: "最新" });
    }

    if (tabs.length > 0) {
      const def = pickDefaultChannel(contentChannels) ?? tabs[0]!;
      return { tabs, defaultTab: def.id };
    }
  }

  const cats = source.categories ?? [];
  if (cats.length > 0) {
    const tabs: HomeTab[] = cats.map((c) => ({ id: c, label: c }));
    const def = pickDefaultChannel(tabs) ?? tabs[0]!;
    return { tabs, defaultTab: def.id };
  }

  const tabs = [...FALLBACK_HOME_TABS];
  const content = tabs.filter((t) => t.id !== "new-drama");
  const def = pickDefaultChannel(content) ?? tabs[0]!;
  return { tabs, defaultTab: def.id };
}
