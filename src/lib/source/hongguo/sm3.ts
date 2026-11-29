import { execFileSync } from "node:child_process";

/**
 * SM3 国密哈希（GB/T 32905-2016，公开标准）。
 * Node 内置 crypto 不含 SM3，按标准自行实现；输出 32 字节摘要。
 * 用于 App 签名线各派生（行为规格 docs/source-spec.md §7）。
 */

const IV = [
  0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600,
  0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e,
];

function rotl(x: number, n: number): number {
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

function ff(j: number, a: number, b: number, c: number): number {
  return j < 16 ? (a ^ b ^ c) >>> 0 : ((a & b) | (a & c) | (b & c)) >>> 0;
}

function gg(j: number, a: number, b: number, c: number): number {
  return j < 16 ? (a ^ b ^ c) >>> 0 : ((a & b) | (~a & c)) >>> 0;
}

function p0(x: number): number {
  return (x ^ rotl(x, 9) ^ rotl(x, 17)) >>> 0;
}

function p1(x: number): number {
  return (x ^ rotl(x, 15) ^ rotl(x, 23)) >>> 0;
}

function compress(v: number[], block: Buffer): void {
  const w = new Uint32Array(68);
  const wt = new Uint32Array(64);
  for (let i = 0; i < 16; i++) w[i] = block.readUInt32BE(i * 4);
  for (let i = 16; i < 68; i++) {
    const x = (w[i - 16]! ^ w[i - 9]! ^ rotl(w[i - 3]!, 15)) >>> 0;
    // 扩展式：P1(W[i-16]⊕W[i-9]⊕(W[i-3]<<<15)) ⊕ (W[i-13]<<<7) ⊕ W[i-6]
    // （与 GB/T 32905 实测等价式一致，已用 openssl SM3 与标准测试向量核对）
    w[i] = (p1(x) ^ rotl(w[i - 13]!, 7) ^ w[i - 6]!) >>> 0;
  }
  for (let i = 0; i < 64; i++) wt[i] = (w[i]! ^ w[i + 4]!) >>> 0;

  let a = v[0]!, b = v[1]!, c = v[2]!, d = v[3]!, e = v[4]!, f = v[5]!, g = v[6]!, h = v[7]!;
  for (let j = 0; j < 64; j++) {
    const t = j < 16 ? 0x79cc4519 : 0x7a879d8a;
    const ss1 = rotl((rotl(a, 12) + e + rotl(t, j % 32)) >>> 0, 7);
    const ss2 = (ss1 ^ rotl(a, 12)) >>> 0;
    const tt1 = (ff(j, a, b, c) + d + ss2 + wt[j]!) >>> 0;
    const tt2 = (gg(j, e, f, g) + h + ss1 + w[j]!) >>> 0;
    d = c;
    c = rotl(b, 9);
    b = a;
    a = tt1;
    h = g;
    g = rotl(f, 19);
    f = e;
    e = p0(tt2);
  }
  const finals = [a, b, c, d, e, f, g, h];
  for (let i = 0; i < 8; i++) v[i] = (v[i]! ^ finals[i]!) >>> 0;
}

export function sm3Digest(input: Buffer): Buffer {
  const v = [...IV];
  const bitLen = input.length * 8;
  const k = (56 - ((input.length + 1) % 64) + 64) % 64;
  const padded = Buffer.concat([
    input,
    Buffer.from([0x80]),
    Buffer.alloc(k, 0),
    (() => {
      const b = Buffer.alloc(8);
      b.writeUInt32BE(Math.floor(bitLen / 2 ** 32), 0);
      b.writeUInt32BE(bitLen >>> 0, 4);
      return b;
    })(),
  ]);
  for (let off = 0; off < padded.length; off += 64) compress(v, padded.subarray(off, off + 64));
  const out = Buffer.alloc(32);
  v.forEach((n, i) => out.writeUInt32BE(n >>> 0, i * 4));
  return out;
}

export function sm3Hex(input: Buffer | string): string {
  return sm3Digest(typeof input === "string" ? Buffer.from(input, "utf8") : input).toString("hex");
}

/** 参考：系统 openssl 支持 sm3 时用于一致性自检（测试用） */
export function opensslRef(input: string): string | null {
  try {
    const out = execFileSync("openssl", ["dgst", "-sm3"], { input, encoding: "utf8" });
    const m = out.match(/= ([0-9a-f]{64})/);
    return m ? m[1]! : null;
  } catch {
    return null;
  }
}
