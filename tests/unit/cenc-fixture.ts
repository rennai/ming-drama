/**
 * CENC 加密 MP4 的测试夹具（行为规格 docs/source-spec.md §13）。
 *
 * 按规范从零搭文件，不用被测模块的任何代码；加密走 node:crypto，被测模块走 WebCrypto——两套独立实现，
 * 解密结果逐字节对得上才算数。同一份构造器还能生成「明文对照文件」：结构与加密版完全相同，只是样本没加密、
 * 加密相关的盒已经是解密后应有的样子（条目类型恢复成原始格式，加密盒变成同大小的 free）。
 */
import { createCipheriv, createHash } from "node:crypto";

type Bytes = Uint8Array;
type Pair = [number, number];

const concat = (...parts: Bytes[]): Bytes => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const total = (...parts: Bytes[]): number => parts.reduce((sum, part) => sum + part.length, 0);

/** 大端的定长整数 */
function word(width: 1 | 2 | 4 | 8, value: number): Bytes {
  const out = new Uint8Array(width);
  const view = new DataView(out.buffer);
  if (width === 1) view.setUint8(0, value);
  else if (width === 2) view.setUint16(0, value);
  else if (width === 4) view.setUint32(0, value);
  else view.setBigUint64(0, BigInt(value));
  return out;
}
const u8 = (value: number) => word(1, value);
const u16 = (value: number) => word(2, value);
const u32 = (value: number) => word(4, value);
const u64 = (value: number) => word(8, value);

const code = (fourcc: string): Bytes => Uint8Array.from(fourcc, (char) => char.charCodeAt(0));
const zeros = (count: number): Bytes => new Uint8Array(count);
/** 普通盒：4 字节长度 + 类型 + 内容 */
const box = (type: string, ...body: Bytes[]): Bytes => concat(u32(8 + total(...body)), code(type), ...body);
/** 64 位长度的盒 */
const largeBox = (type: string, ...body: Bytes[]): Bytes => concat(u32(1), code(type), u64(16 + total(...body)), ...body);
/** FullBox：类型后是 1 字节版本 + 3 字节标志 */
const full = (type: string, version: number, flags: number, ...body: Bytes[]): Bytes =>
  box(type, u8(version), u32(flags).subarray(1), ...body);
/** 换一个类型，长度与内容不变 */
const retype = (bytes: Bytes, type: string): Bytes => concat(bytes.subarray(0, 4), code(type), bytes.subarray(8));

/** 可复现的伪随机字节 */
export const pseudo = (seed: string, count: number): Bytes => {
  const out = new Uint8Array(count);
  for (let at = 0, round = 0; at < count; at += 32, round++) {
    const block = new Uint8Array(createHash("sha256").update(`${seed}:${round}`).digest());
    out.set(block.subarray(0, Math.min(32, count - at)), at);
  }
  return out;
};

export const KEY: Bytes = pseudo("key", 16);
const KID: Bytes = pseudo("kid", 16);

/** 加密一个样本：计数器块 = IV 左对齐补零；各子样本的受保护部分连续使用同一段密钥流 */
function seal(plain: Bytes, iv: Bytes, subs: Pair[] | undefined): Bytes {
  const parts: Pair[] = subs?.length ? subs : [[0, plain.length]];
  const protectedBytes = parts.reduce((sum, [, count]) => sum + count, 0);
  const counter = new Uint8Array(16);
  counter.set(iv);
  // 加密全零得到的正是密钥流
  const stream = new Uint8Array(createCipheriv("aes-128-ctr", KEY, counter).update(new Uint8Array(protectedBytes)));
  const out = Uint8Array.from(plain);
  let used = 0;
  let at = 0;
  for (const [clear, count] of parts) {
    at += clear;
    for (let i = 0; i < count; i++) out[at + i] = stream[used++]! ^ out[at + i]!;
    at += count;
  }
  return out;
}

/** 每样本 IV 的来源 */
export type IvSource = "senc" | "saiz" | "saiz-swapped" | "constant";

export interface FixtureTrack {
  /** vide 或 soun */
  handler: "vide" | "soun";
  /** 原始格式四字符码，如 hvc1、mp4a */
  format: string;
  /** 明文样本 */
  samples: Bytes[];
  /** 每个分块放几个样本（不分片的文件用） */
  chunks: number[];
  /** 子样本表：每样本一组「明文字节数、受保护字节数」；不填即整样本加密 */
  subs?: Pair[][];
  /** 这条轨不加密（样本描述是普通条目，没有 sinf） */
  plain?: boolean;
}

export interface FixtureOptions {
  tracks: FixtureTrack[];
  iv?: IvSource;
  /** 每样本 IV 的字节数 */
  ivSize?: 8 | 16;
  /** 加密方案四字符码 */
  scheme?: string;
  /** tenc 版本 0 的保留字段几个字节（规范 1 个，实测 2 个） */
  tencReserved?: 1 | 2;
  /** 分片文件（moof/mdat 交替）：每片里每条轨放几个样本，循环使用 */
  fragments?: number[];
  /**
   * 分片里数据位置的写法：
   * moof = 标 default-base-is-moof；explicit = tfhd 给基准偏移；
   * explicit-zero = 给了基准偏移但写成 0（写出时位置未定）；legacy = 什么都不给
   */
  fragmentBase?: "moof" | "explicit" | "explicit-zero" | "legacy";
  /** 分片里每条轨拆成两段，第二段不给数据偏移 */
  splitRun?: boolean;
  sizes?: "stsz" | "stz2-4" | "stz2-8" | "stz2-16";
  offsets?: "stco" | "co64";
  /** moov 下带一个 pssh */
  pssh?: boolean;
  /** mdat 用 64 位长度 */
  largeMdat?: boolean;
  /** tenc 版本 1 的分块图样（连续加密、连续跳过的块数） */
  pattern?: Pair;
  /** 只写前几条每样本 IV（制造 IV 条数不足） */
  ivCount?: number;
  /** saiz 用法：saio 给每条辅助信息一个偏移（默认只给第一个，其余连续排列） */
  offsetPerRecord?: boolean;
}

function build(options: FixtureOptions, encrypted: boolean): Bytes {
  const { tracks } = options;
  const iv = options.iv ?? "senc";
  const ivSize = options.ivSize ?? 8;
  const fragmentBase = options.fragmentBase ?? "moof";
  const constantIv = pseudo("constant-iv", ivSize);
  const ivOf = (track: number, index: number) => (iv === "constant" ? constantIv : pseudo(`iv-${track}-${index}`, ivSize));
  const payload = tracks.map((track, t) =>
    track.samples.map((plain, index) => (encrypted && !track.plain ? seal(plain, ivOf(t, index), track.subs?.[index]) : plain)),
  );
  // 明文对照里，加密相关的盒已是解密后的样子：同大小的 free
  const guard = (bytes: Bytes) => (encrypted ? bytes : retype(bytes, "free"));
  const NOTHING: Bytes = new Uint8Array();
  const ftyp = box("ftyp", code("isom"), u32(0x200), code("isom"), code("iso2"), code("mp41"));

  /** 一条辅助信息记录：IV + 可选的子样本表 */
  const record = (t: number, index: number) => {
    const subs = tracks[t]!.subs?.[index];
    return concat(ivOf(t, index), subs ? u16(subs.length) : NOTHING, ...(subs ?? []).flatMap(([clear, count]) => [u16(clear), u32(count)]));
  };
  /** 每样本 IV 的盒：senc，或 saiz + saio（辅助信息排在数据区末尾；偏移相对该轨的基准） */
  const ivBoxes = (t: number, indexes: number[], auxStart: number): Bytes[] => {
    if (iv === "constant" || tracks[t]!.plain) return [];
    const kept = indexes.slice(0, options.ivCount ?? Infinity);
    if (iv === "senc") {
      const withSubs = Boolean(tracks[t]!.subs?.length);
      const fields = kept.flatMap((index) => {
        const table = record(t, index).subarray(ivSize);
        return [ivOf(t, index), ...(withSubs ? [table] : [])];
      });
      return [guard(full("senc", 0, withSubs ? 2 : 0, u32(kept.length), ...fields))];
    }
    const records = kept.map((index) => record(t, index));
    if (iv === "saiz-swapped" && records.some((item) => item.length !== records[0]?.length)) {
      throw new Error("saiz-swapped 只适用于每条辅助信息等长的情况");
    }
    const saiz =
      iv === "saiz-swapped"
        ? full("saiz", 0, 0, u8(records[0]!.length), u32(records.length)) // 实测的字节顺序：默认长度在前、条数在后
        : full("saiz", 0, 0, u32(records.length), u8(0), ...records.map((item) => u8(item.length)));
    // saio：默认只给第一个偏移、各条连续排列（线上与 ffmpeg 的写法）；也可以每条给一个偏移
    const starts = records.map((_item, index) => records.slice(0, index).reduce((sum, item) => sum + item.length, 0));
    const listed = options.offsetPerRecord ? starts : [0];
    const saio = full("saio", 0, 0, u32(listed.length), ...listed.map((offset) => u32(auxStart + offset)));
    return [guard(saiz), guard(saio)];
  };
  /** 样本描述条目：encv / enca 里带 sinf（原始格式、方案、tenc） */
  const entry = (t: number) => {
    const track = tracks[t]!;
    const video = track.handler === "vide";
    const { pattern } = options;
    let tenc: Bytes;
    if (iv === "constant") {
      tenc = full("tenc", 1, 0, u8(0), u8(0), u8(0), u8(1), u8(0), KID, u8(constantIv.length), constantIv);
    } else if (pattern) {
      tenc = full("tenc", 1, 0, u8(0), u8(pattern[0]), u8(pattern[1]), u8(1), u8(ivSize), KID);
    } else {
      tenc = full("tenc", 0, 0, zeros(options.tencReserved ?? 2), u8(1), u8(ivSize), KID);
    }
    const sinf = box("sinf", box("frma", code(track.format)), full("schm", 0, 0, code(options.scheme ?? "cenc"), u32(0x00010000)), box("schi", tenc));
    const head = concat(zeros(6), u16(1), zeros(video ? 70 : 20), video ? box("hvcC", zeros(23)) : full("esds", 0, 0, zeros(12)));
    if (track.plain) return box(track.format, head, box("btrt", zeros(12)));
    return box(encrypted ? (video ? "encv" : "enca") : track.format, head, encrypted ? sinf : retype(sinf, "free"), box("btrt", zeros(12)));
  };
  const trak = (t: number, stbl: Bytes) => {
    const track = tracks[t]!;
    const video = track.handler === "vide";
    return box(
      "trak",
      full("tkhd", 0, 3, u32(0), u32(0), u32(t + 1), u32(0), u32(0), u32(0), u32(0), u16(0), u16(0), u8(video ? 0 : 1), u16(0), zeros(36), u32(0), u32(0)),
      box(
        "mdia",
        full("mdhd", 0, 0, zeros(20)),
        full("hdlr", 0, 0, u32(0), code(track.handler), zeros(12), u8(0)),
        box("minf", box(video ? "vmhd" : "smhd", zeros(video ? 12 : 6)), stbl),
      ),
    );
  };
  const pssh = options.pssh
    ? guard(box("pssh", u32(1), u32(0), pseudo("system-id", 16), u32(0), u32(0)))
    : NOTHING;
  const sizesBox = (lengths: number[]) => {
    const kind = options.sizes ?? "stsz";
    if (kind === "stsz") return full("stsz", 0, 0, u32(0), u32(lengths.length), ...lengths.map(u32));
    if (kind === "stz2-4") {
      const packed: number[] = [];
      lengths.forEach((length, index) => {
        if (index % 2 === 0) packed.push(length << 4);
        else packed[index >> 1] = (packed[index >> 1] ?? 0) | length;
      });
      return full("stz2", 0, 0, u8(4), zeros(3), u32(lengths.length), Uint8Array.from(packed));
    }
    if (kind === "stz2-8") return full("stz2", 0, 0, u8(8), zeros(3), u32(lengths.length), Uint8Array.from(lengths));
    return full("stz2", 0, 0, u8(16), zeros(3), u32(lengths.length), ...lengths.map(u16));
  };
  const offsetsBox = (values: number[]) =>
    options.offsets === "co64"
      ? full("co64", 0, 0, u32(values.length), ...values.map(u64))
      : full("stco", 0, 0, u32(values.length), ...values.map(u32));

  interface Rendered {
    top: Bytes[];
    moovSize: number;
    /** 分片文件里每片的 moof 长度与数据区大小 */
    units: Array<{ moof: Bytes; body: Bytes; moofSize: number }>;
  }
  /** 搭出整个文件。start 是数据区的绝对起点；moofStarts 是各片 moof 的绝对起点 */
  const render = (start: number, moofStarts: number[]): Rendered => {
    if (!options.fragments) {
      // 分块在数据区里按「每条轨轮流放一块」排列
      const order: Array<[number, number]> = [];
      for (let chunk = 0; tracks.some((track) => chunk < track.chunks.length); chunk++) {
        tracks.forEach((track, t) => {
          if (chunk < track.chunks.length) order.push([t, chunk]);
        });
      }
      const firstOf = tracks.map((track) => track.chunks.reduce<number[]>((starts, per) => [...starts, starts.at(-1)! + per], [0]));
      const chunkStart = new Map<string, number>();
      let at = start;
      for (const [t, chunk] of order) {
        chunkStart.set(`${t}:${chunk}`, at);
        for (let index = firstOf[t]![chunk]!; index < firstOf[t]![chunk + 1]!; index++) at += payload[t]![index]!.length;
      }
      // 辅助信息（saiz 用）排在全部样本之后，每条轨一段
      const auxStart: number[] = [];
      tracks.forEach((track, t) => {
        auxStart[t] = at;
        at += total(...track.samples.map((_sample, index) => record(t, index)));
      });
      const stbls = tracks.map((track, t) => {
        const rows = track.chunks.reduce<Array<{ first: number; per: number }>>((list, per, index) => {
          if (list.at(-1)?.per !== per) list.push({ first: index + 1, per });
          return list;
        }, []);
        return box(
          "stbl",
          full("stsd", 0, 0, u32(1), entry(t)),
          full("stsc", 0, 0, u32(rows.length), ...rows.flatMap((row) => [u32(row.first), u32(row.per), u32(1)])),
          sizesBox(track.samples.map((sample) => sample.length)),
          offsetsBox(track.chunks.map((_per, chunk) => chunkStart.get(`${t}:${chunk}`)!)),
          ...ivBoxes(t, track.samples.map((_sample, index) => index), auxStart[t]!),
        );
      });
      const body = concat(
        ...order.flatMap(([t, chunk]) => payload[t]!.slice(firstOf[t]![chunk], firstOf[t]![chunk + 1])),
        ...tracks.map((track, t) => concat(...track.samples.map((_sample, index) => record(t, index)))),
      );
      const moovBytes = box("moov", full("mvhd", 0, 0, zeros(100)), ...stbls.map((stbl, t) => trak(t, stbl)), pssh);
      return { top: [ftyp, moovBytes, options.largeMdat ? largeBox("mdat", body) : box("mdat", body)], moovSize: moovBytes.length, units: [] };
    }

    // 分片：每片里每条轨取几个样本（循环使用），取完为止
    const takes: number[][] = [];
    for (let round = 0, taken = tracks.map(() => 0); tracks.some((track, t) => taken[t]! < track.samples.length); round++) {
      const take = tracks.map((track, t) => Math.min(track.samples.length - taken[t]!, options.fragments![round % options.fragments!.length]!));
      takes.push(take);
      take.forEach((count, t) => {
        taken[t] = taken[t]! + count;
      });
    }
    const indexesOf = () => {
      const taken = tracks.map(() => 0);
      return takes.map((take) =>
        take.map((count, t) => {
          const list = Array.from({ length: count }, (_value, offset) => taken[t]! + offset);
          taken[t] = taken[t]! + count;
          return list;
        }),
      );
    };
    const moovBytes = box(
      "moov",
      full("mvhd", 0, 0, zeros(100)),
      ...tracks.map((_track, t) => trak(t, box("stbl", full("stsd", 0, 0, u32(1), entry(t))))),
      box("mvex", ...tracks.map((_track, t) => full("trex", 0, 0, u32(t + 1), u32(1), u32(0), u32(0), u32(0)))),
      pssh,
    );
    const units = indexesOf().map((indexes, f) => {
      const data = tracks.map((_track, t) => indexes[t]!.map((index) => payload[t]![index]!));
      const aux = tracks.map((track, t) => concat(...indexes[t]!.map((index) => record(t, index))));
      const moofStart = moofStarts[f] ?? 0;
      const makeMoof = (payloadStart: number) => {
        const dataStart: number[] = [];
        let at = payloadStart;
        data.forEach((list) => {
          dataStart.push(at);
          at += total(...list);
        });
        // 各轨的辅助信息首尾相接，排在全部样本之后
        const auxStart: number[] = [];
        aux.forEach((blob) => {
          auxStart.push(at);
          at += blob.length;
        });
        const baseOf = (t: number): number => {
          if (fragmentBase === "explicit") return payloadStart;
          if (fragmentBase === "moof" || fragmentBase === "explicit-zero") return moofStart;
          // 旧写法不给基准：本片第一条有数据的轨从 moof 起点算，后面的轨接着前面那条轨的数据末尾
          const earlier = data.findIndex((list) => list.length);
          if (t === earlier) return moofStart;
          let previous = t - 1;
          while (!data[previous]!.length) previous--;
          return dataStart[previous]! + total(...data[previous]!);
        };
        const trafs = tracks.flatMap((_track, t) => {
          if (!indexes[t]!.length) return [];
          const base = baseOf(t);
          const explicit = fragmentBase === "explicit" || fragmentBase === "explicit-zero";
          const tfhd = full(
            "tfhd",
            0,
            (explicit ? 0x01 : 0) | (fragmentBase === "moof" ? 0x020000 : 0) | 0x02,
            u32(t + 1),
            ...(explicit ? [u32(fragmentBase === "explicit" ? payloadStart : 0)] : []),
            u32(1),
          );
          const parts = (options.splitRun ? [indexes[t]!.slice(0, 1), indexes[t]!.slice(1)] : [indexes[t]!]).filter((part) => part.length);
          let ahead = 0;
          const runs = parts.map((part, order) => {
            const offset = dataStart[t]! + ahead - base;
            ahead += total(...part.map((index) => payload[t]![index]!));
            // 第一段给数据偏移；拆成两段时第二段不给，表示紧接着上一段。标志位依次是：数据偏移、首个样本的标志、每个样本的大小
            return full(
              "trun",
              0,
              // 标志位：0x200 每个样本带大小、0x004 首个样本带标志、0x001 带数据偏移（只有第一段有）
              0x000200 | 0x000004 | (order === 0 ? 1 : 0),
              u32(part.length),
              ...(order === 0 ? [u32(offset)] : []),
              u32(0x02000000),
              ...part.map((index) => u32(tracks[t]!.samples[index]!.length)),
            );
          });
          return [box("traf", tfhd, full("tfdt", 1, 0, u64(f)), ...runs, ...ivBoxes(t, indexes[t]!, auxStart[t]! - base))];
        });
        return box("moof", full("mfhd", 0, 0, u32(f + 1)), ...trafs);
      };
      // 盒的长度不随数值变：先按零位置排一次量出 moof 的长度，再排真正的
      const moofSize = makeMoof(0).length;
      return { moof: makeMoof(moofStart + moofSize + 8), body: concat(...data.flat(), ...aux), moofSize };
    });
    return { top: [ftyp, moovBytes, ...units.flatMap((unit) => [unit.moof, box("mdat", unit.body)])], moovSize: moovBytes.length, units };
  };

  // 各处的偏移由第一遍量出的长度推出，再排第二遍
  const probe = render(0, []);
  if (!options.fragments) return concat(...render(ftyp.length + probe.moovSize + (options.largeMdat ? 16 : 8), []).top);
  const moofStarts: number[] = [];
  let at = ftyp.length + probe.moovSize;
  for (const unit of probe.units) {
    moofStarts.push(at);
    at += unit.moofSize + 8 + unit.body.length;
  }
  return concat(...render(0, moofStarts).top);
}

/** 一份 CENC 加密的 MP4 */
export const buildCenc = (options: FixtureOptions): Bytes => build(options, true);

/** 与 buildCenc 同布局的明文对照文件：解密正确时，输出应与它逐字节一致 */
export const buildClearTwin = (options: FixtureOptions): Bytes => build(options, false);

/** 按轨取出文件里的全部样本（只按规范的常见写法读，用来跟明文文件比对） */
export function samplesOf(bytes: Bytes): Bytes[][] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  interface Frame {
    type: string;
    at: number;
    header: number;
    size: number;
  }
  const list = (start: number, end: number): Frame[] => {
    const out: Frame[] = [];
    for (let at = start; at + 8 <= end; ) {
      const head = view.getUint32(at);
      const header = head === 1 ? 16 : 8;
      const size = head === 1 ? Number(view.getBigUint64(at + 8)) : head === 0 ? end - at : head;
      if (size < header || at + size > end) break;
      out.push({ type: String.fromCharCode(...bytes.subarray(at + 4, at + 8)), at, header, size });
      at += size;
    }
    return out;
  };
  const inner = (frame: Frame): Frame[] => list(frame.at + frame.header, frame.at + frame.size);
  const pick = (frames: Frame[], type: string): Frame[] => frames.filter((frame) => frame.type === type);
  const one = (frame: Frame, ...path: string[]): Frame | null =>
    path.reduce<Frame | null>((found, type) => (found && pick(inner(found), type)[0]) || null, frame);
  /** 顺序读大端整数 */
  const reader = (frame: Frame) => {
    let at = frame.at + frame.header;
    const byte = () => {
      const value = view.getUint8(at);
      at += 1;
      return value;
    };
    return {
      /** 跳过版本字节，读 3 字节标志 */
      flags: () => {
        byte();
        return (byte() << 16) | (byte() << 8) | byte();
      },
      u32: () => {
        const value = view.getUint32(at);
        at += 4;
        return value;
      },
      i32: () => {
        const value = view.getInt32(at);
        at += 4;
        return value;
      },
      skip: (count: number) => {
        at += count;
      },
    };
  };

  const top = list(0, bytes.length);
  const moov = pick(top, "moov")[0];
  if (!moov) return [];
  const traks = pick(inner(moov), "trak");

  if (!top.some((frame) => frame.type === "moof")) {
    return traks.map((trak) => {
      const stbl = one(trak, "mdia", "minf", "stbl")!;
      const size = reader(pick(inner(stbl), "stsz")[0]!);
      size.skip(4);
      size.u32();
      const lengths = Array.from({ length: size.u32() }, () => size.u32());
      const offset = reader(pick(inner(stbl), "stco")[0]!);
      offset.skip(4);
      const chunkOffsets = Array.from({ length: offset.u32() }, () => offset.u32());
      const map = reader(pick(inner(stbl), "stsc")[0]!);
      map.skip(4);
      const rows = Array.from({ length: map.u32() }, () => [map.u32(), map.u32()] as Pair);
      const out: Bytes[] = [];
      let row = -1;
      let index = 0;
      for (let chunk = 0; chunk < chunkOffsets.length && index < lengths.length; chunk++) {
        while (row + 1 < rows.length && rows[row + 1]![0] <= chunk + 1) row++;
        let at = chunkOffsets[chunk]!;
        for (let k = 0; k < rows[row]![1] && index < lengths.length; k++) {
          out.push(bytes.subarray(at, at + lengths[index]!));
          at += lengths[index++]!;
        }
      }
      return out;
    });
  }

  const out: Bytes[][] = traks.map(() => []);
  for (const moof of top) {
    if (moof.type !== "moof") continue;
    for (const traf of pick(inner(moof), "traf")) {
      const boxes = inner(traf);
      const head = reader(pick(boxes, "tfhd")[0]!);
      const flags = head.flags();
      const track = head.u32() - 1;
      let base = moof.at;
      if (flags & 0x020000) base = moof.at;
      else if (flags & 0x01) base = head.u32();
      let at = base;
      for (const trun of pick(boxes, "trun")) {
        const run = reader(trun);
        const runFlags = run.flags();
        const count = run.u32();
        if (runFlags & 0x01) at = base + run.i32();
        if (runFlags & 0x04) run.skip(4);
        for (let i = 0; i < count; i++) {
          if (runFlags & 0x100) run.skip(4);
          const size = run.u32();
          if (runFlags & 0x400) run.skip(4);
          if (runFlags & 0x800) run.skip(4);
          out[track]!.push(bytes.subarray(at, at + size));
          at += size;
        }
      }
    }
  }
  return out;
}
