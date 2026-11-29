/**
 * 纯 JS AES-CTR（64 位大端计数器，与 WebCrypto `AES-CTR` length: 64 行为一致）。
 *
 * 仅在浏览器处于非安全上下文（如局域网 HTTP 访问）缺少 `crypto.subtle` 时作为降级实现；
 * 安全上下文（HTTPS / localhost）下 `cenc.ts` 优先使用原生 WebCrypto。
 */

/** FIPS 197 Figure 7 标准前向 S-box */
// prettier-ignore
const SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]);

const RCON = new Uint8Array([0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]);

/** 前向 T-table（SubBytes + ShiftRows + MixColumns 合并查表），首次用到时惰性生成 */
let tables: { te0: Uint32Array; te1: Uint32Array; te2: Uint32Array; te3: Uint32Array } | null = null;

function getTables() {
  if (tables) return tables;
  const te0 = new Uint32Array(256);
  const te1 = new Uint32Array(256);
  const te2 = new Uint32Array(256);
  const te3 = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const s = SBOX[i]!;
    const s2 = ((s << 1) ^ (s & 0x80 ? 0x1b : 0)) & 0xff;
    const s3 = s2 ^ s;
    te0[i] = ((s2 << 24) | (s << 16) | (s << 8) | s3) >>> 0;
    te1[i] = ((s3 << 24) | (s2 << 16) | (s << 8) | s) >>> 0;
    te2[i] = ((s << 24) | (s3 << 16) | (s2 << 8) | s) >>> 0;
    te3[i] = ((s << 24) | (s << 16) | (s3 << 8) | s2) >>> 0;
  }
  tables = { te0, te1, te2, te3 };
  return tables;
}

export interface AesKey {
  /** 轮密钥（大端 32 位词，长度 4 * (rounds + 1)） */
  readonly rk: Uint32Array;
  /** 轮数：10（AES-128）/ 12（AES-192）/ 14（AES-256） */
  readonly rounds: number;
}

/** 扩展 16 / 24 / 32 字节的 AES 密钥 */
export function expandAesKey(key: Uint8Array): AesKey {
  if (key.length !== 16 && key.length !== 24 && key.length !== 32) {
    throw new RangeError(`AES 密钥长度必须为 16/24/32 字节，收到 ${key.length}`);
  }
  const nk = key.length >>> 2;
  const rounds = nk + 6;
  const words = 4 * (rounds + 1);
  const rk = new Uint32Array(words);
  for (let i = 0; i < nk; i++) {
    const at = i << 2;
    rk[i] = ((key[at]! << 24) | (key[at + 1]! << 16) | (key[at + 2]! << 8) | key[at + 3]!) >>> 0;
  }
  for (let i = nk; i < words; i++) {
    let temp = rk[i - 1]!;
    if (i % nk === 0) {
      temp =
        ((SBOX[(temp >>> 16) & 0xff]! << 24) |
          (SBOX[(temp >>> 8) & 0xff]! << 16) |
          (SBOX[temp & 0xff]! << 8) |
          SBOX[(temp >>> 24) & 0xff]!) ^
        (RCON[i / nk - 1]! << 24);
    } else if (nk === 8 && i % nk === 4) {
      temp =
        (SBOX[(temp >>> 24) & 0xff]! << 24) |
        (SBOX[(temp >>> 16) & 0xff]! << 16) |
        (SBOX[(temp >>> 8) & 0xff]! << 8) |
        SBOX[temp & 0xff]!;
    }
    rk[i] = (rk[i - nk]! ^ temp) >>> 0;
  }
  return { rk, rounds };
}

/**
 * AES-CTR 加/解密（对称运算）：16 字节初始计数器，仅低 64 位按无符号大端递增（模 2^64 回绕，不进位到高 64 位）。
 */
export function aesCtr64(aesKey: AesKey, counter: Uint8Array, data: Uint8Array): Uint8Array {
  if (counter.length !== 16) throw new RangeError(`AES-CTR 计数器必须为 16 字节，收到 ${counter.length}`);
  const out = new Uint8Array(data.length);
  if (data.length === 0) return out;

  const { rk, rounds } = aesKey;
  const { te0, te1, te2, te3 } = getTables();
  const c0 = ((counter[0]! << 24) | (counter[1]! << 16) | (counter[2]! << 8) | counter[3]!) >>> 0;
  const c1 = ((counter[4]! << 24) | (counter[5]! << 16) | (counter[6]! << 8) | counter[7]!) >>> 0;
  let c2 = ((counter[8]! << 24) | (counter[9]! << 16) | (counter[10]! << 8) | counter[11]!) >>> 0;
  let c3 = ((counter[12]! << 24) | (counter[13]! << 16) | (counter[14]! << 8) | counter[15]!) >>> 0;

  const keystream = new Uint8Array(16);
  for (let offset = 0; offset < data.length; offset += 16) {
    let s0 = (c0 ^ rk[0]!) >>> 0;
    let s1 = (c1 ^ rk[1]!) >>> 0;
    let s2 = (c2 ^ rk[2]!) >>> 0;
    let s3 = (c3 ^ rk[3]!) >>> 0;

    let k = 4;
    for (let r = 1; r < rounds; r++) {
      const t0 = te0[(s0 >>> 24) & 0xff]! ^ te1[(s1 >>> 16) & 0xff]! ^ te2[(s2 >>> 8) & 0xff]! ^ te3[s3 & 0xff]! ^ rk[k]!;
      const t1 = te0[(s1 >>> 24) & 0xff]! ^ te1[(s2 >>> 16) & 0xff]! ^ te2[(s3 >>> 8) & 0xff]! ^ te3[s0 & 0xff]! ^ rk[k + 1]!;
      const t2 = te0[(s2 >>> 24) & 0xff]! ^ te1[(s3 >>> 16) & 0xff]! ^ te2[(s0 >>> 8) & 0xff]! ^ te3[s1 & 0xff]! ^ rk[k + 2]!;
      const t3 = te0[(s3 >>> 24) & 0xff]! ^ te1[(s0 >>> 16) & 0xff]! ^ te2[(s1 >>> 8) & 0xff]! ^ te3[s2 & 0xff]! ^ rk[k + 3]!;
      s0 = t0 >>> 0;
      s1 = t1 >>> 0;
      s2 = t2 >>> 0;
      s3 = t3 >>> 0;
      k += 4;
    }

    const o0 =
      ((SBOX[(s0 >>> 24) & 0xff]! << 24) |
        (SBOX[(s1 >>> 16) & 0xff]! << 16) |
        (SBOX[(s2 >>> 8) & 0xff]! << 8) |
        SBOX[s3 & 0xff]!) ^
      rk[k]!;
    const o1 =
      ((SBOX[(s1 >>> 24) & 0xff]! << 24) |
        (SBOX[(s2 >>> 16) & 0xff]! << 16) |
        (SBOX[(s3 >>> 8) & 0xff]! << 8) |
        SBOX[s0 & 0xff]!) ^
      rk[k + 1]!;
    const o2 =
      ((SBOX[(s2 >>> 24) & 0xff]! << 24) |
        (SBOX[(s3 >>> 16) & 0xff]! << 16) |
        (SBOX[(s0 >>> 8) & 0xff]! << 8) |
        SBOX[s1 & 0xff]!) ^
      rk[k + 2]!;
    const o3 =
      ((SBOX[(s3 >>> 24) & 0xff]! << 24) |
        (SBOX[(s0 >>> 16) & 0xff]! << 16) |
        (SBOX[(s1 >>> 8) & 0xff]! << 8) |
        SBOX[s2 & 0xff]!) ^
      rk[k + 3]!;

    const remain = data.length - offset;
    if (remain >= 16) {
      out[offset] = data[offset]! ^ ((o0 >>> 24) & 0xff);
      out[offset + 1] = data[offset + 1]! ^ ((o0 >>> 16) & 0xff);
      out[offset + 2] = data[offset + 2]! ^ ((o0 >>> 8) & 0xff);
      out[offset + 3] = data[offset + 3]! ^ (o0 & 0xff);
      out[offset + 4] = data[offset + 4]! ^ ((o1 >>> 24) & 0xff);
      out[offset + 5] = data[offset + 5]! ^ ((o1 >>> 16) & 0xff);
      out[offset + 6] = data[offset + 6]! ^ ((o1 >>> 8) & 0xff);
      out[offset + 7] = data[offset + 7]! ^ (o1 & 0xff);
      out[offset + 8] = data[offset + 8]! ^ ((o2 >>> 24) & 0xff);
      out[offset + 9] = data[offset + 9]! ^ ((o2 >>> 16) & 0xff);
      out[offset + 10] = data[offset + 10]! ^ ((o2 >>> 8) & 0xff);
      out[offset + 11] = data[offset + 11]! ^ (o2 & 0xff);
      out[offset + 12] = data[offset + 12]! ^ ((o3 >>> 24) & 0xff);
      out[offset + 13] = data[offset + 13]! ^ ((o3 >>> 16) & 0xff);
      out[offset + 14] = data[offset + 14]! ^ ((o3 >>> 8) & 0xff);
      out[offset + 15] = data[offset + 15]! ^ (o3 & 0xff);
    } else {
      keystream[0] = (o0 >>> 24) & 0xff;
      keystream[1] = (o0 >>> 16) & 0xff;
      keystream[2] = (o0 >>> 8) & 0xff;
      keystream[3] = o0 & 0xff;
      keystream[4] = (o1 >>> 24) & 0xff;
      keystream[5] = (o1 >>> 16) & 0xff;
      keystream[6] = (o1 >>> 8) & 0xff;
      keystream[7] = o1 & 0xff;
      keystream[8] = (o2 >>> 24) & 0xff;
      keystream[9] = (o2 >>> 16) & 0xff;
      keystream[10] = (o2 >>> 8) & 0xff;
      keystream[11] = o2 & 0xff;
      keystream[12] = (o3 >>> 24) & 0xff;
      keystream[13] = (o3 >>> 16) & 0xff;
      keystream[14] = (o3 >>> 8) & 0xff;
      keystream[15] = o3 & 0xff;
      for (let i = 0; i < remain; i++) out[offset + i] = data[offset + i]! ^ keystream[i]!;
    }

    c3 = (c3 + 1) >>> 0;
    if (c3 === 0) c2 = (c2 + 1) >>> 0;
  }

  return out;
}
