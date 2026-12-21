/**
 * CENC（cenc 方案，AES-CTR）加密 MP4 的本地解密（行为规格 docs/source-spec.md §13）。
 * 优先使用标准 WebCrypto；在非安全上下文（如局域网 HTTP 访问）缺少 `crypto.subtle` 时自动降级为纯 JS AES-CTR。
 * 服务器不经手视频字节：浏览器直接从视频 CDN 取流，在这里解密。
 */

import { aesCtr64, expandAesKey } from "./aes-ctr";
import { createAesWorker, type AesWorkerHandle } from "./cenc-worker";

export type CencErrorCode = "CENC_UNSUPPORTED" | "CENC_MALFORMED" | "CENC_BAD_KEY" | "CENC_FETCH";

export class CencError extends Error {
  constructor(
    readonly code: CencErrorCode,
    detail = "",
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "CencError";
  }
}

/** 每处理这么多样本让出一次事件循环 */
const SAMPLES_PER_BATCH = 128;

interface Box {
  type: string;
  /** 盒的起始偏移 */
  start: number;
  /** 盒头长度（8 或 16） */
  header: number;
  size: number;
}

/** 样本描述条目里的加密信息 */
interface Protection {
  /** 加密方案四字符码，如 cenc */
  scheme: string;
  /** 原始（未加密时）的样本格式，如 hvc1、mp4a */
  format: string;
  isProtected: boolean;
  /** 每样本 IV 长度；0 表示用常量 IV */
  ivSize: number;
  constantIv: Uint8Array | null;
  /** 分块图样（连续加密、连续跳过的 16 字节块数）；cenc 下只用来识别不支持的形态 */
  crypt: number;
  skip: number;
  sinf: Box;
}

interface SampleEntry {
  box: Box;
  protection: Protection | null;
}

interface Sample {
  offset: number;
  size: number;
  /** 用本轨第几个样本描述（从 0 起） */
  entry: number;
  iv?: Uint8Array;
  /** 子样本表：[明文字节数, 受保护字节数] */
  subs?: Array<[number, number]>;
}

interface Track {
  /** tkhd 里的轨道号 */
  id: number | null;
  /** mdia/hdlr 里的类型：vide、soun…… */
  handler: string | null;
  entries: SampleEntry[];
  /** 分片文件的默认样本描述序号（mvex/trex，从 0 起） */
  defaultEntry: number;
  samples: Sample[];
}

interface Layout {
  tracks: Track[];
  /** 要原地改成 free 的盒：senc、saiz、saio、pssh */
  scrub: Box[];
  fragmented: boolean;
}

/** 文件的字节与视图，连同几个按偏移读写的小工具 */
class File {
  readonly view: DataView;
  constructor(readonly bytes: Uint8Array<ArrayBuffer>) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  type(at: number): string {
    return String.fromCharCode(this.bytes[at]!, this.bytes[at + 1]!, this.bytes[at + 2]!, this.bytes[at + 3]!);
  }
  setType(at: number, type: string): void {
    for (let i = 0; i < 4; i++) this.bytes[at + i] = type.charCodeAt(i);
  }
  /** [start, end) 内的顶层盒；遇到不合理的长度就停 */
  *boxes(start: number, end: number): Generator<Box> {
    let at = start;
    while (at + 8 <= end) {
      let size = this.view.getUint32(at);
      let header = 8;
      if (size === 1) {
        if (at + 16 > end) return;
        const large = this.view.getBigUint64(at + 8);
        if (large > BigInt(Number.MAX_SAFE_INTEGER)) return;
        size = Number(large);
        header = 16;
      } else if (size === 0) {
        size = end - at;
      }
      if (size < header || at + size > end) return;
      yield { type: this.type(at + 4), start: at, header, size };
      at += size;
    }
  }
  child(box: Box, ...path: string[]): Box | null {
    let current: Box | null = box;
    for (const type of path) {
      if (!current) return null;
      current = [...this.boxes(current.start + current.header, current.start + current.size)].find((b) => b.type === type) ?? null;
    }
    return current;
  }
}

/** 顺序读小端无关的定长字段 */
class Reader {
  at: number;
  constructor(
    private readonly file: File,
    at: number,
    private readonly end: number,
  ) {
    this.at = at;
  }
  private need(count: number, what: string): void {
    if (this.at + count > this.end) throw new CencError("CENC_MALFORMED", `${what}被截断`);
  }
  u8(what = "字段"): number {
    this.need(1, what);
    return this.file.view.getUint8(this.at++);
  }
  u16(what = "字段"): number {
    this.need(2, what);
    const value = this.file.view.getUint16(this.at);
    this.at += 2;
    return value;
  }
  u32(what = "字段"): number {
    this.need(4, what);
    const value = this.file.view.getUint32(this.at);
    this.at += 4;
    return value;
  }
  i32(what = "字段"): number {
    this.need(4, what);
    const value = this.file.view.getInt32(this.at);
    this.at += 4;
    return value;
  }
  u64(what = "字段"): number {
    this.need(8, what);
    const value = this.file.view.getBigUint64(this.at);
    this.at += 8;
    return Number(value);
  }
  take(count: number, what = "字段"): Uint8Array {
    this.need(count, what);
    const out = this.file.bytes.subarray(this.at, this.at + count);
    this.at += count;
    return out;
  }
  /** FullBox 的版本与标志 */
  versionFlags(): { version: number; flags: number } {
    const version = this.u8("版本");
    return { version, flags: (this.u8("标志") << 16) | (this.u8("标志") << 8) | this.u8("标志") };
  }
}

const reader = (file: File, box: Box): Reader => new Reader(file, box.start + box.header, box.start + box.size);

/** tenc：默认 IV 长度、常量 IV、是否受保护、分块图样 */
function parseTenc(file: File, box: Box): Omit<Protection, "scheme" | "format" | "sinf"> {
  const r = reader(file, box);
  const { version } = r.versionFlags();
  let crypt = 0;
  let skip = 0;
  if (version === 0) {
    // 规范写保留 1 个字节，实测不少封装器写 2 个：按总长推算（后面固定是 18 字节）
    const reserved = box.size - box.header - 4 - 18;
    if (reserved < 1 || reserved > 2) throw new CencError("CENC_MALFORMED", "tenc 长度异常");
    r.take(reserved, "tenc 保留字段");
  } else {
    r.take(1, "tenc 保留字段");
    crypt = r.u8() & 0x7f;
    skip = r.u8() & 0x7f;
  }
  const isProtected = r.u8() === 1;
  const ivSize = r.u8();
  r.take(16, "默认密钥编号");
  let constantIv: Uint8Array | null = null;
  if (version >= 1 && isProtected && ivSize === 0) constantIv = r.take(r.u8(), "常量 IV");
  return { isProtected, ivSize, constantIv, crypt, skip };
}

/** 样本描述条目：受保护的条目（encv/enca 等）里带一个 sinf */
function parseEntry(file: File, entry: Box): SampleEntry {
  if (entry.type !== "encv" && entry.type !== "enca") return { box: entry, protection: null };
  // 条目 = 盒头 + 6 字节保留 + 2 字节数据引用序号 + 类型相关的固定字段，之后才是子盒
  const audioVersion = file.view.getUint16(entry.start + entry.header + 8);
  const fixed = entry.type === "enca" ? 20 + (audioVersion === 1 ? 16 : audioVersion === 2 ? 36 : 0) : 70;
  const sinf = [...file.boxes(entry.start + entry.header + 8 + fixed, entry.start + entry.size)].find((b) => b.type === "sinf");
  if (!sinf) throw new CencError("CENC_MALFORMED", `${entry.type} 条目里没有 sinf`);
  const frma = file.child(sinf, "frma");
  const schm = file.child(sinf, "schm");
  const tenc = file.child(sinf, "schi", "tenc");
  if (!frma || !schm) throw new CencError("CENC_MALFORMED", "sinf 缺少 frma 或 schm");
  return {
    box: entry,
    protection: {
      scheme: file.type(schm.start + schm.header + 4),
      format: file.type(frma.start + frma.header),
      ...(tenc ? parseTenc(file, tenc) : { isProtected: true, ivSize: 0, constantIv: null, crypt: 0, skip: 0 }),
      sinf,
    },
  };
}

/** stsd 里的全部样本描述条目 */
function parseStsd(file: File, stsd: Box): SampleEntry[] {
  const entries: SampleEntry[] = [];
  for (const entry of file.boxes(stsd.start + stsd.header + 8, stsd.start + stsd.size)) {
    entries.push(parseEntry(file, entry));
  }
  return entries;
}

/** moov 里的轨道：轨道号、类型、样本描述、分片文件的默认样本描述 */
function parseTracks(file: File, moov: Box): Track[] {
  const tracks: Track[] = [];
  const trex = new Map<number, number>();
  for (const trak of file.boxes(moov.start + moov.header, moov.start + moov.size)) {
    if (trak.type === "mvex") {
      for (const box of file.boxes(trak.start + trak.header, trak.start + trak.size)) {
        if (box.type !== "trex") continue;
        const r = reader(file, box);
        r.versionFlags();
        const id = r.u32("轨道号");
        trex.set(id, r.u32("默认样本描述序号") - 1);
      }
      continue;
    }
    if (trak.type !== "trak") continue;
    const tkhd = file.child(trak, "tkhd");
    const stsd = file.child(trak, "mdia", "minf", "stbl", "stsd");
    const hdlr = file.child(trak, "mdia", "hdlr");
    if (!tkhd || !stsd) continue;
    const t = reader(file, tkhd);
    const { version } = t.versionFlags();
    t.take(version === 1 ? 16 : 8, "创建与修改时间");
    const id = t.u32("轨道号");
    tracks.push({
      id,
      handler: hdlr ? file.type(hdlr.start + hdlr.header + 8) : null,
      entries: parseStsd(file, stsd),
      defaultEntry: trex.get(id) ?? 0,
      samples: [],
    });
  }
  return tracks;
}

/** 非分片样本表（stsz/stz2 + stco/co64 + stsc）→ 每个样本的绝对偏移、大小与样本描述序号 */
function tableSamples(file: File, stbl: Box): Array<Omit<Sample, "iv" | "subs">> {
  const stsz = file.child(stbl, "stsz") ?? file.child(stbl, "stz2");
  const offsets = file.child(stbl, "stco") ?? file.child(stbl, "co64");
  const stsc = file.child(stbl, "stsc");
  if (!stsz || !offsets || !stsc) return [];

  const z = reader(file, stsz);
  z.versionFlags();
  let sizes: number[];
  if (stsz.type === "stsz") {
    const fixed = z.u32("固定样本大小");
    sizes = Array.from({ length: z.u32("样本数") }, () => fixed || z.u32("样本大小"));
  } else {
    // stz2：字段宽 4、8 或 16 位；4 位时一个字节装两个样本
    const field = z.u8("字段宽度");
    z.take(3, "保留字段");
    const count = z.u32("样本数");
    if (field === 4) {
      let packed = 0;
      sizes = Array.from({ length: count }, (_, index) => {
        if (index % 2 === 0) packed = z.u8("打包的样本大小");
        return index % 2 === 0 ? packed >> 4 : packed & 0x0f;
      });
    } else {
      sizes = Array.from({ length: count }, () => (field === 8 ? z.u8("样本大小") : field === 16 ? z.u16("样本大小") : z.u32("样本大小")));
    }
  }
  const c = reader(file, offsets);
  c.versionFlags();
  const chunks = Array.from({ length: c.u32("分块数") }, () => (offsets.type === "stco" ? c.u32("分块偏移") : c.u64("分块偏移")));
  const s = reader(file, stsc);
  s.versionFlags();
  const rows = Array.from({ length: s.u32("映射行数") }, () => ({
    first: s.u32("首个分块"),
    per: s.u32("每块样本数"),
    entry: s.u32("样本描述序号") - 1,
  }));

  const out: Array<Omit<Sample, "iv" | "subs">> = [];
  let index = 0;
  let row = -1;
  for (let chunk = 0; chunk < chunks.length && index < sizes.length; chunk++) {
    while (row + 1 < rows.length && rows[row + 1]!.first <= chunk + 1) row++;
    let offset = chunks[chunk]!;
    for (let inChunk = 0; inChunk < (rows[row]?.per ?? 0) && index < sizes.length; inChunk++) {
      out.push({ offset, size: sizes[index]!, entry: rows[row]?.entry ?? 0 });
      offset += sizes[index++]!;
    }
  }
  return out;
}

interface PerSample {
  ivs: Uint8Array[];
  subs: Array<Array<[number, number]> | undefined>;
}

/** senc 盒：每样本一个 IV；标志含 0x2 时还有子样本表 */
function parseSenc(file: File, box: Box, ivSize: number): PerSample {
  const r = reader(file, box);
  const { version, flags } = r.versionFlags();
  if (flags & 0x01) r.take(version === 0 ? 8 : 16, "覆盖的轨道号");
  const count = r.u32("样本数");
  const ivs: Uint8Array[] = [];
  const subs: Array<Array<[number, number]> | undefined> = [];
  for (let i = 0; i < count; i++) {
    ivs.push(ivSize ? r.take(ivSize, "每样本 IV") : new Uint8Array(0));
    if (!(flags & 0x02)) {
      subs.push(undefined);
      continue;
    }
    // 标志含 0x4 时「明文字节数」是 4 字节
    const list: Array<[number, number]> = [];
    for (let n = r.u16("子样本数"); n > 0; n--) {
      list.push([flags & 0x04 ? r.u32("明文字节数") : r.u16("明文字节数"), r.u32("受保护字节数")]);
    }
    subs.push(list);
  }
  return { ivs, subs };
}

/** saiz + saio：每条辅助信息（IV + 可选子样本表）的长度与文件内偏移 */
function parseAux(file: File, saiz: Box, saio: Box, ivSize: number, base: number, pattern: boolean): PerSample {
  const o = reader(file, saio);
  const { version, flags } = o.versionFlags();
  if (flags & 0x01) o.take(8, "辅助信息类型");
  const offsets = Array.from({ length: o.u32("条数") }, () => (version === 0 ? o.u32("偏移") : o.u64("偏移")));

  const z = reader(file, saiz);
  const types = Boolean(z.versionFlags().flags & 0x01);
  if (types) z.take(8, "辅助信息类型");
  const body = saiz.size - saiz.header - 4 - (types ? 8 : 0);
  // 规范是「条数 4 字节、默认长度 1 字节」；实测有封装器把两者对调（写成 08 00 00 06 81）。两种读法里，与盒长度对得上的那种为准
  const first = z.u32("样本数");
  const second = z.u8("默认辅助信息长度");
  const fits = (entries: number, size: number) => 5 + (size ? 0 : entries) === body;
  // 两种读法：规范的「条数在前」，与实测的「默认长度在前」（那 5 个字节是 默认长度 + 条数）
  const readings = [
    { count: first, fixed: second },
    { count: (((first & 0xffffff) << 8) | second) >>> 0, fixed: first >>> 24 },
  ].filter(({ count, fixed }) => fits(count, fixed) && count <= file.bytes.length); // 每条至少占 1 个字节，条数不可能超过文件长度
  if (!readings.length) throw new CencError("CENC_MALFORMED", "saiz 长度异常");
  // 两种都说得通时取条数较少的那种：另一种是把「默认长度」当成了条数的高位，大得离谱
  readings.sort((a, b) => a.count - b.count);
  const { count, fixed } = readings[0]!;
  const sizes = Array.from({ length: count }, () => fixed || z.u8("辅助信息长度"));
  // 每条辅助信息一个偏移；只给一个偏移时，各条从它起连续排列
  let starts = offsets.map((offset) => base + offset);
  if (offsets.length === 1 && count > 1) {
    starts = [starts[0]!];
    for (let i = 1; i < count; i++) starts.push(starts[i - 1]! + sizes[i - 1]!);
  } else if (offsets.length !== count) {
    throw new CencError("CENC_MALFORMED", "saiz 与 saio 条数不一致");
  }

  const ivs: Uint8Array[] = [];
  const subs: Array<Array<[number, number]> | undefined> = [];
  for (let i = 0; i < count; i++) {
    if (sizes[i]! < ivSize) throw new CencError("CENC_MALFORMED", "辅助信息比 IV 还短");
    const r = new Reader(file, starts[i]!, file.bytes.length);
    ivs.push(ivSize ? r.take(ivSize, "每样本 IV") : new Uint8Array(0));
    if (sizes[i] === ivSize) {
      subs.push(undefined);
      continue;
    }
    const list: Array<[number, number]> = [];
    for (let n = r.u16("子样本数"); n > 0; n--) {
      list.push([r.u16("明文字节数"), r.u32("受保护字节数")]);
      if (pattern) r.take(2, "分块图样");
    }
    subs.push(list);
  }
  return { ivs, subs };
}

/** 一个容器（stbl 或 traf）里每样本的 IV 与子样本表；优先 senc，其次 saiz + saio */
function perSample(file: File, container: Box, protection: Protection, base: number): PerSample | null {
  const senc = file.child(container, "senc");
  if (senc) return parseSenc(file, senc, protection.ivSize);
  const saiz = file.child(container, "saiz");
  const saio = file.child(container, "saio");
  if (saiz && saio) {
    return parseAux(file, saiz, saio, protection.ivSize, base, protection.crypt > 0 && protection.skip > 0);
  }
  return protection.ivSize === 0 && protection.constantIv ? { ivs: [], subs: [] } : null;
}

/** 把一批 IV 对到刚推出来的样本上；用常量 IV 时不需要逐样本的 IV */
function attach(samples: Sample[], from: number, per: PerSample | null, protection: Protection): void {
  const fresh = samples.slice(from);
  if (!per) {
    if (protection.constantIv) return;
    throw new CencError("CENC_UNSUPPORTED", "找不到每样本 IV");
  }
  if (protection.ivSize > 0 && per.ivs.length < fresh.length) throw new CencError("CENC_MALFORMED", "每样本 IV 的条数少于样本数");
  fresh.forEach((sample, index) => {
    sample.iv = per.ivs[index];
    sample.subs = per.subs[index];
  });
}

const SCRUB = new Set(["senc", "saiz", "saio", "pssh"]);
const collectScrub = (file: File, container: Box, into: Box[]): void => {
  for (const box of file.boxes(container.start + container.header, container.start + container.size)) {
    if (SCRUB.has(box.type)) into.push(box);
  }
};

const protectionOf = (track: Track, sample: Sample): Protection | null =>
  (track.entries[sample.entry] ?? track.entries[0])?.protection ?? null;

/** 读完 moov 与全部样本表/分片，得到「轨道 + 样本 + 加密信息」 */
function readLayout(file: File): Layout {
  const top = [...file.boxes(0, file.bytes.length)];
  const moov = top.find((b) => b.type === "moov");
  if (!moov) throw new CencError("CENC_MALFORMED", "文件里没有 moov");
  const tracks = parseTracks(file, moov);
  const scrub: Box[] = [];
  collectScrub(file, moov, scrub); // 直接挂在 moov 下的 pssh

  if (!top.some((b) => b.type === "moof")) {
    // 非分片：每条轨的样本表在 moov/trak/mdia/minf/stbl 里
    for (const trak of file.boxes(moov.start + moov.header, moov.start + moov.size)) {
      if (trak.type !== "trak") continue;
      const tkhd = file.child(trak, "tkhd");
      const stbl = file.child(trak, "mdia", "minf", "stbl");
      if (!tkhd || !stbl) continue;
      const t = reader(file, tkhd);
      const { version } = t.versionFlags();
      t.take(version === 1 ? 16 : 8, "创建与修改时间");
      const id = t.u32("轨道号"); // 先读出来再查找：读的操作只能做一次
      const track = tracks.find((item) => item.id === id);
      if (!track) continue;
      track.samples = tableSamples(file, stbl);
      collectScrub(file, stbl, scrub);
      const protection = track.samples.map((sample) => protectionOf(track, sample)).find(Boolean);
      if (protection?.isProtected) attach(track.samples, 0, perSample(file, stbl, protection, 0), protection);
    }
    return { tracks, scrub, fragmented: false };
  }

  // 分片：moof/mdat 交替，每个 traf 自带这一片的样本与 IV
  for (const moof of top) {
    if (moof.type !== "moof") continue;
    let previousEnd = -1; // 本片里上一条轨的数据末尾（每片重新算）
    for (const traf of file.boxes(moof.start + moof.header, moof.start + moof.size)) {
      if (traf.type !== "traf") continue;
      collectScrub(file, traf, scrub);
      const tfhd = file.child(traf, "tfhd");
      if (!tfhd) continue;
      const h = reader(file, tfhd);
      const { version: baseVersion, flags } = h.versionFlags();
      const trackId = h.u32("轨道号"); // 同上：读的操作只能做一次
      const track = tracks.find((item) => item.id === trackId);
      if (!track) continue;
      // 基准数据偏移：版本 0 是 4 字节，版本 1 是 8 字节。写成 0 表示写出时位置还没定、事后也没回填，这时按本片 moof 的起点算
      const explicitBase =
        flags & 0x01 ? (baseVersion === 0 ? h.u32("基准数据偏移") : h.u64("基准数据偏移")) || moof.start : null;
      const description = flags & 0x02 ? h.u32("默认样本描述序号") - 1 : track.defaultEntry;
      if (flags & 0x08) h.u32("默认样本时长");
      const defaultSize = flags & 0x10 ? h.u32("默认样本大小") : 0;
      // 基准：tfhd 给的；标了 default-base-is-moof 就是本片 moof 的起点；否则第一条轨默认是 moof 起点，后面的轨接着上一条轨的数据末尾
      const baseIsMoof = Boolean(flags & 0x020000);
      const base = explicitBase ?? (baseIsMoof || previousEnd < 0 ? moof.start : previousEnd);
      // 分片里辅助信息的偏移与样本数据用同一个基准；旧写法（没有基准信息）时是文件内的绝对偏移
      const auxBase = explicitBase ?? (baseIsMoof ? moof.start : 0);
      const from = track.samples.length;
      let cursor = base;
      for (const trun of file.boxes(traf.start + traf.header, traf.start + traf.size)) {
        if (trun.type !== "trun") continue;
        const u = reader(file, trun);
        const { flags: runFlags } = u.versionFlags();
        const count = u.u32("样本数");
        if (runFlags & 0x01) cursor = base + u.i32("数据偏移"); // 没给数据偏移就接着上一个样本的末尾
        if (runFlags & 0x04) u.u32("首个样本标志");
        for (let i = 0; i < count; i++) {
          if (runFlags & 0x100) u.u32("样本时长");
          const size = runFlags & 0x200 ? u.u32("样本大小") : defaultSize;
          if (runFlags & 0x400) u.u32("样本标志");
          if (runFlags & 0x800) u.take(4, "样本合成时间偏移");
          track.samples.push({ offset: cursor, size, entry: description });
          cursor += size;
        }
      }
      const protection = track.entries[track.samples[from]?.entry ?? description] ?? track.entries[0];
      if (protection?.protection?.isProtected) {
        attach(track.samples, from, perSample(file, traf, protection.protection, auxBase), protection.protection);
      }
      previousEnd = cursor; // 本片里下一条轨的数据接着这里
    }
  }
  return { tracks, scrub, fragmented: true };
}

/** 一个样本里受保护部分的字节总数 */
const protectedLength = (sample: Sample): number =>
  sample.subs?.length ? sample.subs.reduce((sum, [, bytes]) => sum + bytes, 0) : sample.size;

/** 第 index 个子样本的受保护部分在样本内的起始偏移 */
function protectedOffsets(sample: Sample): number[] {
  if (!sample.subs?.length) return [0];
  const out: number[] = [];
  let at = 0;
  for (const [clear, bytes] of sample.subs) {
    at += clear;
    out.push(at);
    at += bytes;
  }
  return out;
}

/**
 * 让出一次事件循环（不用定时器，避免浏览器的嵌套定时器下限）。
 * 用完把两端都关掉：没关的通道在 Node 里会一直拽住事件循环，脚本解密完就退不出去（2026-11-27 冒烟时发现）。
 */
const yieldToEventLoop = (): Promise<void> =>
  new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      resolve();
    };
    channel.port2.postMessage(0);
  });

export interface DecryptOptions {
  /** 进度回调：0 到 1 */
  onProgress?: (ratio: number) => void;
  signal?: AbortSignal;
  /**
   * 就地解密：直接改写入参的缓冲，不再拷贝一份（省掉峰值双倍内存，0003 计划 §2.3）。
   * 仅当入参为 Uint8Array（自带 ArrayBuffer）时生效；默认 false 不破坏既有调用方与单测约定。
   */
  inPlace?: boolean;
}

const toFile = (data: ArrayBuffer | Uint8Array, inPlace = false): File => {
  const source = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (inPlace && source instanceof Uint8Array && source.buffer instanceof ArrayBuffer) {
    // 就地模式：直接改写入参缓冲，调用方不再使用原数据（省一次全量拷贝）
    return new File(source as Uint8Array<ArrayBuffer>);
  }
  // 拷贝一份再改，不动调用方传入的数据
  const copy = new Uint8Array(source.length) as Uint8Array<ArrayBuffer>;
  copy.set(source);
  return new File(copy);
};


/** 文件里的加密概况（诊断用）；没有受保护的样本时返回 null */
export interface CencInfo {
  fragmented: boolean;
  scheme: string;
  /** 受保护的样本数与受保护字节数 */
  samples: number;
  encryptedBytes: number;
}

export function inspectCenc(data: ArrayBuffer | Uint8Array): CencInfo | null {
  const parsed = readLayout(toFile(data));
  const jobs = collectJobs(parsed);
  if (!jobs.length) return null;
  return {
    fragmented: parsed.fragmented,
    scheme: jobs[0]!.protection.scheme,
    samples: jobs.length,
    encryptedBytes: jobs.reduce((sum, { sample }) => sum + protectedLength(sample), 0),
  };
}

interface Job {
  sample: Sample;
  protection: Protection;
}

const collectJobs = (parsed: Layout): Job[] => {
  const jobs: Job[] = [];
  for (const track of parsed.tracks) {
    for (const sample of track.samples) {
      const protection = protectionOf(track, sample);
      if (protection?.isProtected) jobs.push({ sample, protection });
    }
  }
  return jobs;
};

/** 受保护的样本必须落在数据区（mdat）里；落到文件头或别的盒里说明定位错了，再解只会把文件解坏 */
function assertSamplesInMdat(file: File, jobs: Job[]): void {
  const ranges = [...file.boxes(0, file.bytes.length)]
    .filter((box) => box.type === "mdat")
    .map((box) => [box.start + box.header, box.start + box.size] as const);
  if (!ranges.length) throw new CencError("CENC_MALFORMED", "文件里没有 mdat");
  for (const { sample } of jobs) {
    const inside = ranges.some(([from, to]) => sample.offset >= from && sample.offset + sample.size <= to);
    if (!inside) throw new CencError("CENC_MALFORMED", "样本数据不在数据区里");
  }
}

type CtrMode =
  | { kind: "direct"; decrypt: (counter: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>) => Promise<Uint8Array> | Uint8Array }
  | { kind: "worker"; worker: AesWorkerHandle };

/** 优先用原生 WebCrypto；非安全上下文（如局域网 HTTP）下浏览器不提供 crypto.subtle，自动降级为纯 JS AES-CTR（优先批量 Worker） */
async function createCtrMode(rawKey: Uint8Array<ArrayBuffer>): Promise<CtrMode> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.importKey === "function" && typeof subtle.decrypt === "function") {
    const cryptoKey = await subtle.importKey("raw", rawKey, "AES-CTR", false, ["decrypt"]);
    return {
      kind: "direct",
      decrypt: async (counter, data) =>
        new Uint8Array(await subtle.decrypt({ name: "AES-CTR", counter, length: 64 }, cryptoKey, data)),
    };
  }
  const worker = createAesCtrWorker();
  if (worker) {
    return { kind: "worker", worker };
  }
  // 无 Worker 环境（Node 单测等）：回落主线程纯 JS 实现
  const aesKey = expandAesKey(rawKey);
  return { kind: "direct", decrypt: (counter, data) => aesCtr64(aesKey, counter, data) };
}

/** 单例 Worker：同页多次解密复用同一线程；闲置 60 秒自动销毁释放内存；线程崩溃后清空引用 */
const WORKER_IDLE_MS = 60_000;
let sharedAesWorker: AesWorkerHandle | null = null;
let workerIdleTimer: ReturnType<typeof setTimeout> | null = null;
let activeWorkerCalls = 0;

function touchAesWorkerIdle(): void {
  if (workerIdleTimer) clearTimeout(workerIdleTimer);
  workerIdleTimer = setTimeout(() => {
    workerIdleTimer = null;
    if (activeWorkerCalls === 0 && sharedAesWorker) {
      sharedAesWorker.dispose();
      sharedAesWorker = null;
    }
  }, WORKER_IDLE_MS);
  (workerIdleTimer as { unref?: () => void }).unref?.();
}

function createAesCtrWorker(): AesWorkerHandle | null {
  if (!sharedAesWorker?.alive) {
    sharedAesWorker = createAesWorker(() => {
      sharedAesWorker = null;
    });
  }
  if (sharedAesWorker) touchAesWorkerIdle();
  return sharedAesWorker;
}

/**
 * 解密一份 CENC（cenc）加密的 MP4，返回解密后的字节（已把加密标记改成普通格式）。
 * 文件里没有受保护的样本时原样返回。
 */
export async function decryptCencMp4(
  data: ArrayBuffer | Uint8Array,
  key: Uint8Array,
  options: DecryptOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const file = toFile(data, options.inPlace === true);
  const parsed = readLayout(file);
  const jobs = collectJobs(parsed);
  if (!jobs.length) return file.bytes;
  assertSamplesInMdat(file, jobs);

  for (const { protection } of jobs) {
    if (protection.scheme !== "cenc") throw new CencError("CENC_UNSUPPORTED", `加密方案 ${protection.scheme}`);
    if (protection.crypt > 0 || protection.skip > 0) throw new CencError("CENC_UNSUPPORTED", "分块图样加密（只加密一部分块）");
  }
  if (key.length !== 16 && key.length !== 24 && key.length !== 32) throw new CencError("CENC_BAD_KEY");
  const rawKey = new Uint8Array(key);
  const mode = await createCtrMode(rawKey);

  const total = jobs.reduce((sum, { sample }) => sum + protectedLength(sample), 0);
  let done = 0;
  options.onProgress?.(0);
  if (mode.kind === "worker") activeWorkerCalls += 1;
  try {
    for (let at = 0; at < jobs.length; at += SAMPLES_PER_BATCH) {
      options.signal?.throwIfAborted();
      const batchJobs = jobs.slice(at, at + SAMPLES_PER_BATCH);
      if (mode.kind === "worker") {
        // Worker 批量路径：整批 128 样本打包进单块缓冲，仅 1 次 postMessage 往返
        const prepared = batchJobs.map(({ sample, protection }) => {
          const iv = sample.iv?.length ? sample.iv : protection.constantIv;
          if (!iv || (iv.length !== 8 && iv.length !== 16)) throw new CencError("CENC_UNSUPPORTED", "找不到可用的 IV");
          const starts = protectedOffsets(sample);
          if (sample.subs?.length && starts.length !== sample.subs.length) throw new CencError("CENC_MALFORMED", "子样本表异常");
          const lengths = sample.subs?.length ? sample.subs.map(([, bytes]) => bytes) : [sample.size];
          let sampleBytes = 0;
          for (let i = 0; i < starts.length; i++) {
            const from = sample.offset + starts[i]!;
            if (from + lengths[i]! > file.bytes.length) throw new CencError("CENC_MALFORMED", "样本数据越界");
            sampleBytes += lengths[i]!;
          }
          const counter = new Uint8Array(16);
          counter.set(iv);
          return { sample, starts, lengths, sampleBytes, counter };
        });
        const batchTotal = prepared.reduce((sum, item) => sum + item.sampleBytes, 0);
        if (batchTotal > 0) {
          const counters = new Uint8Array(prepared.length * 16);
          const lengths = new Uint32Array(prepared.length);
          const batchData = new Uint8Array(batchTotal);
          let cursor = 0;
          prepared.forEach((item, idx) => {
            counters.set(item.counter, idx * 16);
            lengths[idx] = item.sampleBytes;
            for (let i = 0; i < item.starts.length; i++) {
              const from = item.sample.offset + item.starts[i]!;
              batchData.set(file.bytes.subarray(from, from + item.lengths[i]!), cursor);
              cursor += item.lengths[i]!;
            }
          });
          const plainBatch = await mode.worker.decryptBatch(rawKey, counters, lengths, batchData);
          cursor = 0;
          for (const item of prepared) {
            for (let i = 0; i < item.starts.length; i++) {
              const len = item.lengths[i]!;
              file.bytes.set(plainBatch.subarray(cursor, cursor + len), item.sample.offset + item.starts[i]!);
              cursor += len;
            }
          }
          done += batchTotal;
        }
      } else {
        await Promise.all(
          batchJobs.map(async ({ sample, protection }) => {
            const iv = sample.iv?.length ? sample.iv : protection.constantIv;
            if (!iv || (iv.length !== 8 && iv.length !== 16)) throw new CencError("CENC_UNSUPPORTED", "找不到可用的 IV");
            const counter = new Uint8Array(16);
            counter.set(iv); // IV 左对齐，右侧补零
            if (!sample.subs?.length) {
              if (sample.offset + sample.size > file.bytes.length) throw new CencError("CENC_MALFORMED", "样本数据越界");
              if (sample.size > 0) {
                const slice = file.bytes.subarray(sample.offset, sample.offset + sample.size);
                const plain = await mode.decrypt(counter, slice);
                file.bytes.set(plain, sample.offset);
                done += sample.size;
              }
              return;
            }
            // 同一样本内各子样本的受保护部分连续使用同一段密钥流：拼成一段一次解密，再各自写回
            const starts = protectedOffsets(sample);
            if (starts.length !== sample.subs.length) throw new CencError("CENC_MALFORMED", "子样本表异常");
            const lengths = sample.subs.map(([, bytes]) => bytes);
            const joined = new Uint8Array(lengths.reduce((sum, bytes) => sum + bytes, 0));
            const sampleLen = joined.length;
            let cursor = 0;
            for (let i = 0; i < starts.length; i++) {
              const from = sample.offset + starts[i]!;
              if (from + lengths[i]! > file.bytes.length) throw new CencError("CENC_MALFORMED", "样本数据越界");
              joined.set(file.bytes.subarray(from, from + lengths[i]!), cursor);
              cursor += lengths[i]!;
            }
            const plain = joined.length === 0 ? joined : await mode.decrypt(counter, joined);
            cursor = 0;
            for (let i = 0; i < starts.length; i++) {
              file.bytes.set(plain.subarray(cursor, cursor + lengths[i]!), sample.offset + starts[i]!);
              cursor += lengths[i]!;
            }
            done += sampleLen;
          }),
        );
      }
      options.onProgress?.(Math.min(1, done / total));
      if (at + SAMPLES_PER_BATCH < jobs.length) await yieldToEventLoop();
    }
  } finally {
    if (mode.kind === "worker") {
      activeWorkerCalls = Math.max(0, activeWorkerCalls - 1);
      touchAesWorkerIdle();
    }
  }

  // 改写标记（文件长度与所有偏移都不变）：条目类型恢复成原始格式；sinf 与加密相关的盒原地改成同大小的 free
  for (const track of parsed.tracks) {
    for (const entry of track.entries) {
      if (!entry.protection) continue;
      file.setType(entry.box.start + 4, entry.protection.format);
      file.setType(entry.protection.sinf.start + 4, "free");
    }
  }
  for (const box of parsed.scrub) file.setType(box.start + 4, "free");
  options.signal?.throwIfAborted();
  return file.bytes;
}

/**
 * 把取链给的内容密钥（32 位十六进制）转成字节；格式不对返回 null。
 */
export function keyFromHex(hex: string): Uint8Array | null {
  const text = hex.trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(text)) return null;
  return Uint8Array.from(text.match(/../g)!, (pair) => Number.parseInt(pair, 16));
}

/** 把解密、取流过程中的错误翻成给用户看的一句话 */
export function describeMediaError(error: unknown): string {
  if (!(error instanceof CencError)) return error instanceof Error ? error.message : "未知错误";
  switch (error.code) {
    case "CENC_FETCH":
      return `取流失败（${error.message.replace(/^CENC_FETCH: ?/, "")}）`;
    case "CENC_UNSUPPORTED":
      return "这一集的加密方式浏览器解不了";
    case "CENC_BAD_KEY":
      return "密钥格式不对，无法解密";
    default:
      return "解密失败，文件可能已损坏";
  }
}

/** 取流的文件大小上限：解密要把整个文件放进内存 */
export const MAX_MEDIA_BYTES = 256 * 1024 * 1024;
/**
 * 主地址超过这么久还没下完，就同时向备用地址要一份。
 * 2026-11-26 实测：同一个 4MB 的文件，在个别 CDN 主机上要 11–12 秒，换备用主机 0.2–0.5 秒；正常的地址 0.5 秒内就下完了。
 */
export const HEDGE_AFTER_MS = 1200;

export interface FetchOptions extends DecryptOptions {
  /** 进度回调：0 到 1（取流的前 90% 算下载、后 10% 算解密） */
  onProgress?: (ratio: number) => void;
  /** 文件大小上限，超过即中止 */
  maxBytes?: number;
  /** 同一条流的备用地址：主地址慢或失败时改用它 */
  backupUrl?: string;
}

/** 从视频 CDN 取流（不带 Referer、不带 Cookie）并解密，得到可直接交给播放器或保存的文件 */
export async function fetchEncryptedMedia(url: string, key: Uint8Array, options: FetchOptions = {}): Promise<Blob> {
  const bytes = await downloadFirst(url, options);
  const report = options.onProgress;
  // inPlace: true——bytes 是本函数刚下载的私有缓冲，就地解密省掉峰值双倍内存（0003 §2.3）
  const decrypted = await decryptCencMp4(bytes, key, {
    signal: options.signal,
    inPlace: true,
    onProgress: report ? (ratio) => report(0.9 + ratio * 0.1) : undefined,
  });
  return new Blob([decrypted], { type: "video/mp4" });
}

/** 一次进行中的取流 */
interface Download {
  done: Promise<Uint8Array>;
  abort: () => void;
}

/** 向一个地址取流。非 2xx、空正文、超过上限、网络异常都报取流错误；调用方自己取消时原样抛出取消错误 */
function startDownload(
  url: string,
  parent: AbortSignal | undefined,
  limit: number,
  onBytes: (loaded: number, total: number) => void,
): Download {
  const controller = new AbortController();
  // 调用方取消时这一路也跟着取消；另外调用方（downloadFirst）会在分出胜负后单独取消它
  const forward = () => controller.abort(parent?.reason);
  if (parent?.aborted) forward();
  else parent?.addEventListener("abort", forward, { once: true });
  const done = (async () => {
    let response: Response;
    try {
      response = await fetch(url, { referrerPolicy: "no-referrer", credentials: "omit", signal: controller.signal });
    } catch (error) {
      if (parent?.aborted) throw error;
      throw new CencError("CENC_FETCH", error instanceof Error ? error.message : String(error));
    }
    if (!response.ok) throw new CencError("CENC_FETCH", `HTTP ${response.status}`);
    const total = Number(response.headers.get("content-length") ?? 0);
    if (total > limit) {
      await response.body?.cancel();
      throw new CencError("CENC_FETCH", "文件过大");
    }
    const bytes = await readBody(response, (loaded) => onBytes(loaded, total), controller.signal, limit, total);
    if (!bytes.length) throw new CencError("CENC_FETCH", "空正文");
    return bytes;
  })();
  return { done, abort: () => controller.abort() };
}

/**
 * 取流：先用主地址；它 HEDGE_AFTER_MS 内没下完就同时向备用地址要，谁先下完用谁，另一路立即中止。
 * 主地址直接失败（比如 403）时立刻改要备用地址，不等。没有备用地址时就是普通的取流。
 */
function downloadFirst(url: string, options: FetchOptions): Promise<Uint8Array> {
  const backupUrl = options.backupUrl && options.backupUrl !== url ? options.backupUrl : undefined;
  const limit = options.maxBytes ?? MAX_MEDIA_BYTES;
  const report = options.onProgress;
  let farthest = 0;
  // 进度取两路里走得最远的那条，免得换了地址后进度倒退
  const onBytes = (loaded: number, total: number) => {
    if (!report || !total) return;
    farthest = Math.max(farthest, Math.min(0.9, (loaded / total) * 0.9));
    report(farthest);
  };

  return new Promise<Uint8Array>((resolve, reject) => {
    const running = new Set<Download>();
    let pending = 0;
    let mainFailure: unknown = null;
    let backupFailure: unknown = null;
    let rival: Download | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const wrapUp = () => {
      if (timer) clearTimeout(timer);
      for (const item of running) item.abort();
    };
    const failed = (error: unknown, isMain: boolean) => {
      if (isMain) mainFailure = error;
      else backupFailure = error;
      if (--pending > 0) return;
      wrapUp();
      reject(mainFailure ?? backupFailure);
    };
    const start = (address: string, isMain: boolean): Download => {
      pending++;
      const item = startDownload(address, options.signal, limit, onBytes);
      running.add(item);
      item.done.then(
        (bytes) => {
          wrapUp();
          resolve(bytes);
        },
        (error: unknown) => {
          running.delete(item);
          // 主地址不行：有备用地址就立刻改要它，不必再等
          if (isMain && backupUrl && !rival && !options.signal?.aborted) {
            mainFailure = error;
            startRival();
            pending--; // 主地址这一路已经结束，换成备用地址接着等
            return;
          }
          failed(error, isMain);
        },
      );
      return item;
    };
    const startRival = () => {
      if (rival || !backupUrl) return;
      if (timer) clearTimeout(timer);
      rival = start(backupUrl, false);
    };

    if (backupUrl) timer = setTimeout(startRival, HEDGE_AFTER_MS);
    start(url, true);
  });
}

async function readBody(
  response: Response,
  onProgress?: (loaded: number) => void,
  signal?: AbortSignal,
  limit = Number.MAX_SAFE_INTEGER,
  declaredTotal = 0,
): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const canPrealloc = Number.isFinite(declaredTotal) && declaredTotal > 0 && declaredTotal <= limit;
  let prealloc: Uint8Array | null = canPrealloc ? new Uint8Array(declaredTotal) : null;
  const parts: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    signal?.throwIfAborted();
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.length > limit) {
      await reader.cancel();
      throw new CencError("CENC_FETCH", "文件过大");
    }
    if (prealloc) {
      if (loaded + value.length <= prealloc.length) {
        prealloc.set(value, loaded);
      } else {
        // 实收字节超过声明的 Content-Length：无缝回退动态拼接
        if (loaded > 0) parts.push(prealloc.slice(0, loaded));
        parts.push(value);
        prealloc = null;
      }
    } else {
      parts.push(value);
    }
    loaded += value.length;
    onProgress?.(loaded);
  }
  if (prealloc) {
    return loaded === prealloc.length ? prealloc : prealloc.slice(0, loaded);
  }
  const out = new Uint8Array(loaded);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
