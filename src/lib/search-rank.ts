import type { SearchGroup, SeriesSummary } from "@/lib/source/types";

/**
 * 搜索结果相关度分级重排与噪声折叠（design.md §5.4）：
 * 上游各源常对长剧名分词泛召回或塞入推荐补位；本地按关键词匹配度分档重排，
 * 将高相关命中置顶展示（跨源按相关度优先，同档按来源优先级与上游原序），
 * 低相关凑数结果收进「更多相关推荐」折叠区，避免满屏无关剧集。
 */

export interface RankedSearchItem {
  item: SeriesSummary;
  sourceLabel: string;
  /** 匹配档位：0=完全一致 1=子串/全词包含 2=题材标签命中 3=高模糊匹配 4=部分命中 5=纯推荐凑数 */
  tier: 0 | 1 | 2 | 3 | 4 | 5;
}

export interface SearchRankResult {
  /** 主区展示的结果（高相关命中；若全部源均无高相关命中且已加载完成，则降级全量展示防空屏） */
  primary: RankedSearchItem[];
  /** 默认折叠的「更多相关推荐」（低相关/上游补位结果） */
  related: RankedSearchItem[];
  /** true 表示无任何高相关命中，primary 是上游原始结果兜底 */
  usedFallback: boolean;
}

/** 归一化文本：NFKC + 小写 + 去除空白与各类标点符号 */
export function normalizeSearchText(input: string): string {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

/** 按空白与标点拆出非空词元（用于「重生 军嫂」等多词查询） */
function splitTokens(input: string): string[] {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .split(/[\s\p{P}\p{S}]+/u)
    .filter(Boolean);
}

/** 提取相邻二元组集合（bigram），用于度量中文长剧名的连续局部命中度 */
function bigramsOf(s: string): Set<string> {
  const out = new Set<string>();
  const chars = Array.from(s);
  for (let i = 0; i < chars.length - 1; i++) {
    out.add(chars[i]! + chars[i + 1]!);
  }
  return out;
}

/** 两个短字符串的最长公共连续子串长度 */
function longestCommonSubstringLen(a: string, b: string): number {
  const ca = Array.from(a);
  const cb = Array.from(b);
  if (!ca.length || !cb.length) return 0;
  let best = 0;
  const prev = new Uint16Array(cb.length + 1);
  for (let i = 1; i <= ca.length; i++) {
    let diag = 0;
    for (let j = 1; j <= cb.length; j++) {
      const saved = prev[j]!;
      if (ca[i - 1] === cb[j - 1]) {
        const cur = diag + 1;
        prev[j] = cur;
        if (cur > best) best = cur;
      } else {
        prev[j] = 0;
      }
      diag = saved;
    }
  }
  return best;
}

interface ScoreDetail {
  tier: 0 | 1 | 2 | 3 | 4 | 5;
  /** 同档位内的二级分（越大越靠前） */
  subScore: number;
}

function scoreItem(
  item: SeriesSummary,
  nq: string,
  qTokens: string[],
  qChars: Set<string>,
  qBigrams: Set<string>,
): ScoreDetail {
  if (!nq) return { tier: 5, subScore: 0 };

  const nt = normalizeSearchText(item.title);
  const ntags = item.tags.map(normalizeSearchText).filter(Boolean);

  // Tier 0：标题完全一致
  if (nt === nq) {
    return { tier: 0, subScore: 1 };
  }

  // Tier 1：标题完整包含查询词 / 查询词完整包含标题 / 多词全部在标题中命中
  if (nt.includes(nq)) {
    const startsBonus = nt.startsWith(nq) ? 1 : 0;
    const lenRatio = nq.length / Math.max(nt.length, 1);
    return { tier: 1, subScore: 2 + startsBonus + lenRatio };
  }
  if (nt.length >= 2 && nq.includes(nt)) {
    const lenRatio = nt.length / Math.max(nq.length, 1);
    return { tier: 1, subScore: 1 + lenRatio };
  }
  if (qTokens.length >= 2 && qTokens.every((t) => nt.includes(t))) {
    const covered = qTokens.reduce((acc, t) => acc + t.length, 0) / Math.max(nt.length, 1);
    return { tier: 1, subScore: Math.min(covered, 0.99) };
  }

  // Tier 2：题材/标签命中（短查询如「漫剧」「甜宠」，或多词查询全部命中标题+标签）
  if (nq.length <= 6 && ntags.some((t) => t === nq || (nq.length >= 2 && t.includes(nq)))) {
    const exact = ntags.some((t) => t === nq) ? 1 : 0;
    return { tier: 2, subScore: 1 + exact };
  }
  if (
    qTokens.length >= 2 &&
    qTokens.every((tok) => nt.includes(tok) || ntags.some((t) => t === tok || (tok.length >= 2 && t.includes(tok))))
  ) {
    return { tier: 2, subScore: 0.5 };
  }

  // 计算字符覆盖率、二元组覆盖率与最长公共连续子串
  const tChars = new Set(Array.from(nt));
  let hitChars = 0;
  for (const ch of qChars) {
    if (tChars.has(ch)) hitChars++;
  }
  const charCoverage = qChars.size > 0 ? hitChars / qChars.size : 0;

  let hitBigrams = 0;
  if (qBigrams.size > 0 && nt.length >= 2) {
    const tBigrams = bigramsOf(nt);
    for (const bg of qBigrams) {
      if (tBigrams.has(bg)) hitBigrams++;
    }
  }
  const bigramCoverage = qBigrams.size > 0 ? hitBigrams / qBigrams.size : 0;
  const lcsLen = qChars.size > 0 && hitChars >= 2 ? longestCommonSubstringLen(nq, nt) : hitChars;
  const qLen = Array.from(nq).length;

  // Tier 3：高覆盖度模糊匹配（漏字/错别字/词序微调）
  if (
    (qLen >= 4 && bigramCoverage >= 0.5 && charCoverage >= 0.65) ||
    (qLen === 3 && lcsLen >= 2 && charCoverage >= 0.66)
  ) {
    return { tier: 3, subScore: bigramCoverage * 0.6 + charCoverage * 0.4 };
  }

  // Tier 4：部分字词命中（或标签命中任一词元）
  const tagPartial =
    qTokens.some((tok) => tok.length >= 2 && ntags.some((t) => t.includes(tok))) ||
    ntags.some((t) => t.length >= 2 && nq.includes(t));
  if (hitBigrams > 0 || hitChars > 0 || tagPartial) {
    const score = bigramCoverage * 0.55 + charCoverage * 0.35 + (tagPartial ? 0.1 : 0);
    return { tier: 4, subScore: score };
  }

  // Tier 5：完全不相关（上游推荐/猜你喜欢凑数）
  return { tier: 5, subScore: 0 };
}

export interface RankOptions {
  /** 是否允许在无高相关命中时把全部低相关结果兜底展示在主区（默认 true；有源仍在搜索中时传 false 避免先闪无关剧） */
  fallbackToAll?: boolean;
}

/**
 * 对多来源搜索结果按相关度重排，并拆分为「主结果」与「更多相关推荐（折叠）」。
 *  - 同源内按 id 去重；跨源保留同名剧（不同源清晰度/免费集数不同，方便用户切换来源观看）。
 *  - 高相关（tier 0–3）进 primary；低相关（tier 4–5）进 related。
 *  - 若 primary 为空且 fallbackToAll=true（所有源均返回后仍无标题/标签命中，如搜演员名），则整体降级到 primary 不白屏。
 */
export function rankSearchGroups(
  query: string,
  groups: SearchGroup[],
  options: RankOptions = {},
): SearchRankResult {
  const { fallbackToAll = true } = options;
  const nq = normalizeSearchText(query);
  const qTokens = splitTokens(query);
  const qChars = new Set(Array.from(nq));
  const qBigrams = bigramsOf(nq);

  interface Entry {
    ranked: RankedSearchItem;
    subScore: number;
    sourceRank: number;
    origIndex: number;
  }

  const seen = new Set<string>();
  const entries: Entry[] = [];

  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi]!;
    for (let ii = 0; ii < g.items.length; ii++) {
      const item = g.items[ii]!;
      const key = `${item.source}:${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const { tier, subScore } = scoreItem(item, nq, qTokens, qChars, qBigrams);
      entries.push({
        ranked: { item, sourceLabel: g.sourceLabel, tier },
        subScore,
        sourceRank: gi,
        origIndex: ii,
      });
    }
  }

  const cmp = (a: Entry, b: Entry) => {
    if (a.ranked.tier !== b.ranked.tier) return a.ranked.tier - b.ranked.tier;
    // 同档位内二级分差明显时按相关度排；相近则维持来源优先级与上游原序
    if (Math.abs(a.subScore - b.subScore) > 1e-6) return b.subScore - a.subScore;
    if (a.sourceRank !== b.sourceRank) return a.sourceRank - b.sourceRank;
    return a.origIndex - b.origIndex;
  };

  const primaryEntries = entries.filter((e) => e.ranked.tier <= 3).sort(cmp);
  const relatedEntries = entries.filter((e) => e.ranked.tier >= 4).sort(cmp);

  if (primaryEntries.length === 0 && relatedEntries.length > 0 && fallbackToAll) {
    // 兜底态：按来源优先级 + 上游原序保留，不打乱上游对演员/简介匹配的排序
    const fallback = [...entries]
      .sort((a, b) => a.sourceRank - b.sourceRank || a.origIndex - b.origIndex)
      .map((e) => e.ranked);
    return { primary: fallback, related: [], usedFallback: true };
  }

  return {
    primary: primaryEntries.map((e) => e.ranked),
    related: relatedEntries.map((e) => e.ranked),
    usedFallback: false,
  };
}

/** 统计单源高相关条数（供来源筛选 chip 展示准确计数） */
export function countPrimaryInGroup(query: string, group: SearchGroup): number {
  return rankSearchGroups(query, [group], { fallbackToAll: false }).primary.length;
}
