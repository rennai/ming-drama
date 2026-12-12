import type { SourceAdapter } from "./adapter";
import type { SeriesSummary } from "./types";

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const ROMAN_DIGITS: Record<string, number> = {
  Ⅰ: 1,
  Ⅱ: 2,
  Ⅲ: 3,
  Ⅳ: 4,
  Ⅴ: 5,
  Ⅵ: 6,
  Ⅶ: 7,
  Ⅷ: 8,
  Ⅸ: 9,
  Ⅹ: 10,
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
  VI: 6,
  VII: 7,
  VIII: 8,
  IX: 9,
  X: 10,
};

const TRAILING_SEP_RE = /[\s：:\-—·_/|,，]+$/;

/** 解析中文/阿拉伯/罗马数字季号（1..99） */
export function parseSeasonToken(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return n >= 1 && n <= 99 ? n : null;
  }
  if (s in ROMAN_DIGITS) return ROMAN_DIGITS[s]!;
  if (s === "十") return 10;
  if (/^十[一二三四五六七八九]$/.test(s)) return 10 + (CN_DIGITS[s[1]!] ?? 0);
  if (/^[二三四五六七八九]十$/.test(s)) return (CN_DIGITS[s[0]!] ?? 0) * 10;
  if (/^[二三四五六七八九]十[一二三四五六七八九]$/.test(s)) {
    return (CN_DIGITS[s[0]!] ?? 0) * 10 + (CN_DIGITS[s[2]!] ?? 0);
  }
  if (s.length === 1 && s in CN_DIGITS) {
    const n = CN_DIGITS[s]!;
    return n >= 1 ? n : null;
  }
  return null;
}

export interface SeasonTitleInfo {
  /** 去除季号/部号及尾部标点后的剧名主干 */
  stem: string;
  /** 提取到的季号；无明确季号时为 null */
  season: number | null;
}

/**
 * 从剧名提取主干与季号（避免误伤开头或中间的「第/季」字，如「第一夫人第二季」「季总的小娇妻2」「大明第一权臣第二季」）。
 */
export function parseSeasonInfo(title: string): SeasonTitleInfo {
  const original = title.normalize("NFKC").trim();
  if (!original) return { stem: "", season: null };

  // 1. 「第X季/部/卷/篇/辑」（可在末尾，或后接冒号/破折号副标题如「某某第2季：风云再起」）
  const diMatch = original.match(
    /^(.{2,}?)[\s：:\-—·_/]*第\s*([一二三四五六七八九十\d]+)\s*[季部卷篇辑](?:\s*$|\s*[：:\-—·]\s*.+$)/,
  );
  if (diMatch) {
    const season = parseSeasonToken(diMatch[2]!);
    const stem = diMatch[1]!.replace(TRAILING_SEP_RE, "").trim();
    if (stem) return { stem, season };
  }

  // 2. 「S2 / Season 2」（末尾或后接副标题分隔符）
  const sMatch = original.match(
    /^(.{2,}?)[\s：:\-—·_/]*S(?:eason)?\s*0*([1-9]\d?)(?:\s*$|\s*[：:\-—·]\s*.+$)/i,
  );
  if (sMatch) {
    const season = parseSeasonToken(sMatch[2]!);
    const stem = sMatch[1]!.replace(TRAILING_SEP_RE, "").trim();
    if (stem) return { stem, season };
  }

  // 3. 括号季号：「某某剧（二）」「某某剧(2)」「某某剧（Ⅱ）」
  const parenMatch = original.match(
    /^(.{2,}?)[\s：:\-—·_/]*\(\s*([一二三四五六七八九十\d]+|I{1,3}|IV|VI{0,3}|IX|X|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ])\s*\)\s*$/,
  );
  if (parenMatch) {
    const season = parseSeasonToken(parenMatch[2]!);
    if (season !== null && season <= 20) {
      const stem = parenMatch[1]!.replace(TRAILING_SEP_RE, "").trim();
      if (stem) return { stem, season };
    }
  }

  // 4. 末尾罗马数字：「某某剧Ⅱ」「某某剧II」「某某剧III」（经 NFKC 后 Ⅱ→II）
  const romanMatch = original.match(
    /^(.{2,}?)[\s：:\-—·_/]*(III|II|IV|VI{1,3}|IX|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ])\s*$/,
  );
  if (romanMatch) {
    const season = parseSeasonToken(romanMatch[2]!);
    const stem = romanMatch[1]!.replace(TRAILING_SEP_RE, "").trim();
    if (stem) return { stem, season };
  }

  // 5. 末尾纯数字（如「蜜梨传3」「季总的小娇妻2」；限定 1..20，避免误伤年份「1988」等）
  const numMatch = original.match(/^(.{2,}?)[\s：:\-—·_/]*([1-9]\d?)\s*$/);
  if (numMatch) {
    const n = Number(numMatch[2]);
    if (n >= 1 && n <= 20) {
      const stem = numMatch[1]!.replace(TRAILING_SEP_RE, "").trim();
      if (stem) return { stem, season: n };
    }
  }

  // 6. 末尾「下部 / 续集 / 终章 / 番外」
  const wordMatch = original.match(/^(.{2,}?)[\s：:\-—·_/]*(?:下部|续集|后传)\s*$/);
  if (wordMatch) {
    const stem = wordMatch[1]!.replace(TRAILING_SEP_RE, "").trim();
    if (stem) return { stem, season: 2 };
  }

  return { stem: original, season: null };
}

/** 归一化剧名得到同剧归组键（去除末尾季/部编号） */
export function normalizeGroupKey(title: string, fallbackId: string): string {
  const { stem } = parseSeasonInfo(title);
  return stem || fallbackId;
}

function normMatchText(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

function isSeriesMatch(baseNorm: string, candidateTitle: string): boolean {
  if (!baseNorm) return false;
  const candInfo = parseSeasonInfo(candidateTitle);
  const candStemNorm = normMatchText(candInfo.stem);
  const candFullNorm = normMatchText(candidateTitle);
  if (!candStemNorm) return false;
  if (candStemNorm === baseNorm) return true;
  if (baseNorm.length >= 3 && candStemNorm.length >= 3) {
    if (candStemNorm.startsWith(baseNorm) || baseNorm.startsWith(candStemNorm)) return true;
    if (candFullNorm.startsWith(baseNorm) && candInfo.season !== null) return true;
  }
  return false;
}

/**
 * 过滤并排序疑似续作候选列表：
 *  1. 仅保留同主干系列（避免推荐噪声）；
 *  2. 排除当前剧自身；
 *  3. 按「更高季（升序） > 未标注季号 > 更低季（降序） > 同季号」排序。
 */
export function rankSequelCandidates(
  currentId: string,
  currentTitle: string,
  candidates: SeriesSummary[],
  limit = 12,
): SeriesSummary[] {
  const { stem, season: currentSeason } = parseSeasonInfo(currentTitle);
  const baseNorm = normMatchText(stem);
  const baseSeason = currentSeason ?? 1;

  const dedup = new Map<string, SeriesSummary>();
  for (const item of candidates) {
    if (!item.id || item.id === currentId) continue;
    if (!isSeriesMatch(baseNorm, item.title)) continue;
    const prev = dedup.get(item.id);
    if (!prev) {
      dedup.set(item.id, item);
    } else if (prev.statusUnknown && !item.statusUnknown) {
      // 优先保留状态信息更完整的条目（如 searchWeb 含完结/连载态）
      dedup.set(item.id, item);
    }
  }

  const scored = Array.from(dedup.values()).map((item, idx) => {
    const info = parseSeasonInfo(item.title);
    const exactStem = normMatchText(info.stem) === baseNorm ? 0 : 1;
    const s = info.season;
    let tier: number;
    let order: number;
    if (s !== null && s > baseSeason) {
      tier = 0; // 下一季优先，按季号升序（如第2季→第3季→第4季）
      order = s;
    } else if (s === null) {
      tier = 1;
      order = idx;
    } else if (s < baseSeason) {
      tier = 2; // 更早季按季号降序（如第3季→第2季→第1季）
      order = -s;
    } else {
      tier = 3;
      order = idx;
    }
    return { item, tier, exactStem, order, idx };
  });

  scored.sort(
    (a, b) =>
      a.tier - b.tier || a.exactStem - b.exactStem || a.order - b.order || a.idx - b.idx,
  );
  return scored.slice(0, limit).map((x) => x.item);
}

/** 通用续作查找（供西饭/河马/海外源/自定义源复用）：取当前详情剧名主干后搜索并过滤排序 */
export async function findSequelsBySearch(
  adapter: Pick<SourceAdapter, "detail" | "search">,
  id: string,
): Promise<SeriesSummary[]> {
  const detail = await adapter.detail(id).catch(() => null);
  const title = detail?.summary.title ?? "";
  if (!title) return [];
  const { stem } = parseSeasonInfo(title);
  if (stem.length < 2) return [];
  const group = await adapter.search(stem).catch(() => null);
  if (!group || group.failed || group.items.length === 0) return [];
  return rankSequelCandidates(id, title, group.items);
}
