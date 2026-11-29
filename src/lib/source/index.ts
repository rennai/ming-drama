import { getConfigSnapshot } from "../config";
import type { SourceAdapter } from "./adapter";
import type { CatalogResult, ChannelDef } from "./types";
import { TtlCache } from "./ttl-cache";
import { FixedDataAdapter } from "./fixtures";
import { adapter as hongguoAdapter } from "./hongguo";
import { adapter as xifanAdapter } from "./xifan";
import { adapter as hemaAdapter } from "./hema";
import { adapter as overseasAdapter } from "./overseas";

/**
 * 来源注册表。可用来源由超管系统配置约束（design.md §5.3）：
 * 红果为核心不可关；西饭/河马/海外源看开关；自定义源（苹果 CMS）看列表。
 * 固定数据模式只返回固定实现。
 */

const CATALOG_STALE_MS = 3 * 60_000;
const CATALOG_TTL_MS = 20 * 60_000;
const CATALOG_CAPACITY = 200;

const g = globalThis as unknown as {
  __mingdramaAdapters?: SourceAdapter[];
  __mingdramaCatalogCache?: TtlCache<CatalogResult>;
};

function getCatalogCache(): TtlCache<CatalogResult> {
  if (!g.__mingdramaCatalogCache) {
    g.__mingdramaCatalogCache = new TtlCache<CatalogResult>(
      CATALOG_TTL_MS,
      CATALOG_CAPACITY,
      CATALOG_STALE_MS,
    );
  }
  return g.__mingdramaCatalogCache;
}

export function isFixedMode(): boolean {
  const v = process.env.MINGDRAMA_FIXED_DATA;
  return v === "1" || v === "true";
}

function buildAdapters(): SourceAdapter[] {
  if (isFixedMode()) return [new FixedDataAdapter()];
  const cfg = getConfigSnapshot();
  const list: SourceAdapter[] = [hongguoAdapter];
  if (cfg.builtinSources.xifan) list.push(xifanAdapter);
  if (cfg.builtinSources.hema) list.push(hemaAdapter);
  // 海外源开关 → ReelShort（design.md §5.3「海外源」单一入口）
  if (cfg.builtinSources.overseas) list.push(overseasAdapter);
  for (const cs of cfg.customSources) {
    if (!cs.enabled) continue;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require("./applecms") as {
      makeAdapter: (c: { id: string; name: string; api: string; enabled: boolean }) => SourceAdapter;
    };
    list.push(m.makeAdapter(cs));
  }
  return list;
}

export function getAdapters(): SourceAdapter[] {
  // 开发环境 HMR 会重编译本模块，但 globalThis 跨重编译存活——旧适配器实例会让取源层改动失效。
  // 构建很轻（读配置 + 建对象），开发期每次重建保证改动即改即生效；生产环境维持缓存。
  if (process.env.NODE_ENV !== "production") return buildAdapters();
  if (!g.__mingdramaAdapters) g.__mingdramaAdapters = buildAdapters();
  return g.__mingdramaAdapters;
}

/** 配置变更后失效缓存（管理后台保存时调用） */
export function invalidateAdapters(): void {
  g.__mingdramaAdapters = undefined;
  g.__mingdramaCatalogCache?.invalidate();
}

/**
 * 统一服务端目录 SWR 缓存（覆盖红果/西饭/河马/海外源/自定义源）：
 *  - 3 分钟新鲜期直接内存返回，3~20 分钟陈旧期秒返并后台静默刷新；
 *  - 仅缓存非空且未失败的结果，避免上游瞬态抖动污染缓存；
 *  - 固定数据模式直接穿透，避免干扰测试数据。
 */
export async function getCatalogCached(
  adapter: SourceAdapter,
  opts: { category: string; genre?: string; page: number; sort: "hot" | "new" },
): Promise<CatalogResult> {
  if (isFixedMode()) return adapter.catalog(opts);
  const key = `${adapter.id}|${opts.category}|${opts.genre ?? ""}|${opts.sort}|${opts.page}`;
  return getCatalogCache().get(key, () => adapter.catalog(opts), {
    shouldCache: (r) => r.items.length > 0 && !r.failed,
  });
}

export function getAdapter(sourceId?: string): SourceAdapter | null {
  const list = getAdapters();
  if (!sourceId) return list[0] ?? null;
  return list.find((a) => a.id === sourceId) ?? null;
}

/** 按请求里的 ?source= 选适配器（不带=首个来源）；来源不存在或未启用时为 null */
export function getAdapterFromQuery(params: URLSearchParams): SourceAdapter | null {
  return getAdapter(params.get("source") ?? undefined);
}

export interface SourceEntry {
  id: string;
  label: string;
  site?: string;
  enabled: boolean;
  core: boolean;
  /** 一级频道（如红果：真人/漫剧/AI/榜单；空=无频道层，直接使用 categories） */
  channels: ChannelDef[];
  /** 扁平「题材」选项（无频道层时使用；空=该源无可选分类） */
  categories: string[];
  /** 该来源支持的排序（空=不显示排序） */
  sorts: ("hot" | "new")[];
}

export function listSources(): SourceEntry[] {
  return getAdapters().map((a, i) => ({
    id: a.id,
    label: a.label,
    site: a.site ?? undefined,
    enabled: true,
    core: i === 0,
    channels: a.channels ? a.channels() : [],
    categories: a.categories(),
    sorts: a.sorts(),
  }));
}
