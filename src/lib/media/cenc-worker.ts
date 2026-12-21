/**
 * 非安全上下文（局域网 HTTP）纯 JS AES-CTR 的 Web Worker 封装（0003 计划 §2.3）。
 *
 * 背景：`crypto.subtle` 仅在安全上下文（HTTPS / localhost）可用；局域网 HTTP 访问时
 * `cenc.ts` 会降级到纯 JS AES-CTR（`aes-ctr.ts`）。大文件在主线程跑纯 JS 解密会卡住
 * 触摸/滑动手势，这里把同一份计算搬进轻量 Worker，`ArrayBuffer` 以 Transferable
 * 零拷贝往返，主线程完全不被阻塞。
 *
 * 源码说明：下面的 `AES_CTR_WORKER_SOURCE` 是 `aes-ctr.ts` 纯 JS 实现的自包含副本
 * （无法用 `fn.toString()` 注入——生产构建 minify 后闭包变量名不可控）。
 * 副本与主实现的逐字节等价性由 `tests/unit/cenc.test.ts` 的冒烟测试保证，漂移即测试失败。
 */

/** 与 aes-ctr.ts 等价的 AES-CTR-64（64 位大端计数器、IV 左对齐补零）自包含 Worker 源码 */
export const AES_CTR_WORKER_SOURCE = `
var SBOX = new Uint8Array([0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16]);
var RCON = new Uint8Array([0x01,0x02,0x04,0x08,0x10,0x20,0x40,0x80,0x1b,0x36]);
var tables = null;
function getTables() {
  if (tables) return tables;
  var te0 = new Uint32Array(256), te1 = new Uint32Array(256), te2 = new Uint32Array(256), te3 = new Uint32Array(256);
  for (var i = 0; i < 256; i++) {
    var sb = SBOX[i];
    var s2 = ((sb << 1) ^ (sb & 0x80 ? 0x1b : 0)) & 0xff;
    var s3 = s2 ^ sb;
    te0[i] = ((s2 << 24) | (sb << 16) | (sb << 8) | s3) >>> 0;
    te1[i] = ((s3 << 24) | (s2 << 16) | (sb << 8) | sb) >>> 0;
    te2[i] = ((sb << 24) | (s3 << 16) | (s2 << 8) | sb) >>> 0;
    te3[i] = ((sb << 24) | (sb << 16) | (s3 << 8) | s2) >>> 0;
  }
  tables = { te0: te0, te1: te1, te2: te2, te3: te3 };
  return tables;
}
function expandAesKey(key) {
  if (key.length !== 16 && key.length !== 24 && key.length !== 32) throw new RangeError("bad key length");
  var nk = key.length >>> 2;
  var rounds = nk + 6;
  var words = 4 * (rounds + 1);
  var rk = new Uint32Array(words);
  for (var i = 0; i < nk; i++) {
    var at = i << 2;
    rk[i] = ((key[at] << 24) | (key[at + 1] << 16) | (key[at + 2] << 8) | key[at + 3]) >>> 0;
  }
  for (var j = nk; j < words; j++) {
    var temp = rk[j - 1];
    if (j % nk === 0) {
      temp = ((SBOX[(temp >>> 16) & 0xff] << 24) | (SBOX[(temp >>> 8) & 0xff] << 16) | (SBOX[temp & 0xff] << 8) | SBOX[(temp >>> 24) & 0xff]) ^ (RCON[j / nk - 1] << 24);
    } else if (nk === 8 && j % nk === 4) {
      temp = (SBOX[(temp >>> 24) & 0xff] << 24) | (SBOX[(temp >>> 16) & 0xff] << 16) | (SBOX[(temp >>> 8) & 0xff] << 8) | SBOX[temp & 0xff];
    }
    rk[j] = (rk[j - nk] ^ temp) >>> 0;
  }
  return { rk: rk, rounds: rounds };
}
function aesCtr64(aesKey, counter, data) {
  if (counter.length !== 16) throw new RangeError("bad counter length");
  var out = new Uint8Array(data.length);
  if (data.length === 0) return out;
  var rk = aesKey.rk, rounds = aesKey.rounds;
  var tb = getTables();
  var te0 = tb.te0, te1 = tb.te1, te2 = tb.te2, te3 = tb.te3;
  var c0 = ((counter[0] << 24) | (counter[1] << 16) | (counter[2] << 8) | counter[3]) >>> 0;
  var c1 = ((counter[4] << 24) | (counter[5] << 16) | (counter[6] << 8) | counter[7]) >>> 0;
  var c2 = ((counter[8] << 24) | (counter[9] << 16) | (counter[10] << 8) | counter[11]) >>> 0;
  var c3 = ((counter[12] << 24) | (counter[13] << 16) | (counter[14] << 8) | counter[15]) >>> 0;
  var ks = new Uint8Array(16);
  for (var offset = 0; offset < data.length; offset += 16) {
    var s0 = (c0 ^ rk[0]) >>> 0, s1 = (c1 ^ rk[1]) >>> 0, s2 = (c2 ^ rk[2]) >>> 0, s3 = (c3 ^ rk[3]) >>> 0;
    var k = 4;
    for (var r = 1; r < rounds; r++) {
      var t0 = te0[(s0 >>> 24) & 0xff] ^ te1[(s1 >>> 16) & 0xff] ^ te2[(s2 >>> 8) & 0xff] ^ te3[s3 & 0xff] ^ rk[k];
      var t1 = te0[(s1 >>> 24) & 0xff] ^ te1[(s2 >>> 16) & 0xff] ^ te2[(s3 >>> 8) & 0xff] ^ te3[s0 & 0xff] ^ rk[k + 1];
      var t2 = te0[(s2 >>> 24) & 0xff] ^ te1[(s3 >>> 16) & 0xff] ^ te2[(s0 >>> 8) & 0xff] ^ te3[s1 & 0xff] ^ rk[k + 2];
      var t3 = te0[(s3 >>> 24) & 0xff] ^ te1[(s0 >>> 16) & 0xff] ^ te2[(s1 >>> 8) & 0xff] ^ te3[s2 & 0xff] ^ rk[k + 3];
      s0 = t0 >>> 0; s1 = t1 >>> 0; s2 = t2 >>> 0; s3 = t3 >>> 0;
      k += 4;
    }
    var o0 = ((SBOX[(s0 >>> 24) & 0xff] << 24) | (SBOX[(s1 >>> 16) & 0xff] << 16) | (SBOX[(s2 >>> 8) & 0xff] << 8) | SBOX[s3 & 0xff]) ^ rk[k];
    var o1 = ((SBOX[(s1 >>> 24) & 0xff] << 24) | (SBOX[(s2 >>> 16) & 0xff] << 16) | (SBOX[(s3 >>> 8) & 0xff] << 8) | SBOX[s0 & 0xff]) ^ rk[k + 1];
    var o2 = ((SBOX[(s2 >>> 24) & 0xff] << 24) | (SBOX[(s3 >>> 16) & 0xff] << 16) | (SBOX[(s0 >>> 8) & 0xff] << 8) | SBOX[s1 & 0xff]) ^ rk[k + 2];
    var o3 = ((SBOX[(s3 >>> 24) & 0xff] << 24) | (SBOX[(s0 >>> 16) & 0xff] << 16) | (SBOX[(s1 >>> 8) & 0xff] << 8) | SBOX[s2 & 0xff]) ^ rk[k + 3];
    var remain = data.length - offset;
    if (remain >= 16) {
      out[offset] = data[offset] ^ ((o0 >>> 24) & 0xff);
      out[offset + 1] = data[offset + 1] ^ ((o0 >>> 16) & 0xff);
      out[offset + 2] = data[offset + 2] ^ ((o0 >>> 8) & 0xff);
      out[offset + 3] = data[offset + 3] ^ (o0 & 0xff);
      out[offset + 4] = data[offset + 4] ^ ((o1 >>> 24) & 0xff);
      out[offset + 5] = data[offset + 5] ^ ((o1 >>> 16) & 0xff);
      out[offset + 6] = data[offset + 6] ^ ((o1 >>> 8) & 0xff);
      out[offset + 7] = data[offset + 7] ^ (o1 & 0xff);
      out[offset + 8] = data[offset + 8] ^ ((o2 >>> 24) & 0xff);
      out[offset + 9] = data[offset + 9] ^ ((o2 >>> 16) & 0xff);
      out[offset + 10] = data[offset + 10] ^ ((o2 >>> 8) & 0xff);
      out[offset + 11] = data[offset + 11] ^ (o2 & 0xff);
      out[offset + 12] = data[offset + 12] ^ ((o3 >>> 24) & 0xff);
      out[offset + 13] = data[offset + 13] ^ ((o3 >>> 16) & 0xff);
      out[offset + 14] = data[offset + 14] ^ ((o3 >>> 8) & 0xff);
      out[offset + 15] = data[offset + 15] ^ (o3 & 0xff);
    } else {
      ks[0] = (o0 >>> 24) & 0xff; ks[1] = (o0 >>> 16) & 0xff; ks[2] = (o0 >>> 8) & 0xff; ks[3] = o0 & 0xff;
      ks[4] = (o1 >>> 24) & 0xff; ks[5] = (o1 >>> 16) & 0xff; ks[6] = (o1 >>> 8) & 0xff; ks[7] = o1 & 0xff;
      ks[8] = (o2 >>> 24) & 0xff; ks[9] = (o2 >>> 16) & 0xff; ks[10] = (o2 >>> 8) & 0xff; ks[11] = o2 & 0xff;
      ks[12] = (o3 >>> 24) & 0xff; ks[13] = (o3 >>> 16) & 0xff; ks[14] = (o3 >>> 8) & 0xff; ks[15] = o3 & 0xff;
      for (var n = 0; n < remain; n++) out[offset + n] = data[offset + n] ^ ks[n];
    }
    c3 = (c3 + 1) >>> 0;
    if (c3 === 0) c2 = (c2 + 1) >>> 0;
  }
  return out;
}
var cachedKey = null;
var cachedAesKey = null;
function aesCtr64InPlace(aesKey, counters, counterOffset, buf, dataOffset, len) {
  if (len === 0) return;
  var rk = aesKey.rk, rounds = aesKey.rounds;
  var tb = getTables();
  var te0 = tb.te0, te1 = tb.te1, te2 = tb.te2, te3 = tb.te3;
  var c0 = ((counters[counterOffset] << 24) | (counters[counterOffset + 1] << 16) | (counters[counterOffset + 2] << 8) | counters[counterOffset + 3]) >>> 0;
  var c1 = ((counters[counterOffset + 4] << 24) | (counters[counterOffset + 5] << 16) | (counters[counterOffset + 6] << 8) | counters[counterOffset + 7]) >>> 0;
  var c2 = ((counters[counterOffset + 8] << 24) | (counters[counterOffset + 9] << 16) | (counters[counterOffset + 10] << 8) | counters[counterOffset + 11]) >>> 0;
  var c3 = ((counters[counterOffset + 12] << 24) | (counters[counterOffset + 13] << 16) | (counters[counterOffset + 14] << 8) | counters[counterOffset + 15]) >>> 0;
  var ks = new Uint8Array(16);
  for (var offset = 0; offset < len; offset += 16) {
    var s0 = (c0 ^ rk[0]) >>> 0, s1 = (c1 ^ rk[1]) >>> 0, s2 = (c2 ^ rk[2]) >>> 0, s3 = (c3 ^ rk[3]) >>> 0;
    var k = 4;
    for (var r = 1; r < rounds; r++) {
      var t0 = te0[(s0 >>> 24) & 0xff] ^ te1[(s1 >>> 16) & 0xff] ^ te2[(s2 >>> 8) & 0xff] ^ te3[s3 & 0xff] ^ rk[k];
      var t1 = te0[(s1 >>> 24) & 0xff] ^ te1[(s2 >>> 16) & 0xff] ^ te2[(s3 >>> 8) & 0xff] ^ te3[s0 & 0xff] ^ rk[k + 1];
      var t2 = te0[(s2 >>> 24) & 0xff] ^ te1[(s3 >>> 16) & 0xff] ^ te2[(s0 >>> 8) & 0xff] ^ te3[s1 & 0xff] ^ rk[k + 2];
      var t3 = te0[(s3 >>> 24) & 0xff] ^ te1[(s0 >>> 16) & 0xff] ^ te2[(s1 >>> 8) & 0xff] ^ te3[s2 & 0xff] ^ rk[k + 3];
      s0 = t0 >>> 0; s1 = t1 >>> 0; s2 = t2 >>> 0; s3 = t3 >>> 0;
      k += 4;
    }
    var o0 = ((SBOX[(s0 >>> 24) & 0xff] << 24) | (SBOX[(s1 >>> 16) & 0xff] << 16) | (SBOX[(s2 >>> 8) & 0xff] << 8) | SBOX[s3 & 0xff]) ^ rk[k];
    var o1 = ((SBOX[(s1 >>> 24) & 0xff] << 24) | (SBOX[(s2 >>> 16) & 0xff] << 16) | (SBOX[(s3 >>> 8) & 0xff] << 8) | SBOX[s0 & 0xff]) ^ rk[k + 1];
    var o2 = ((SBOX[(s2 >>> 24) & 0xff] << 24) | (SBOX[(s3 >>> 16) & 0xff] << 16) | (SBOX[(s0 >>> 8) & 0xff] << 8) | SBOX[s1 & 0xff]) ^ rk[k + 2];
    var o3 = ((SBOX[(s3 >>> 24) & 0xff] << 24) | (SBOX[(s0 >>> 16) & 0xff] << 16) | (SBOX[(s1 >>> 8) & 0xff] << 8) | SBOX[s2 & 0xff]) ^ rk[k + 3];
    var at = dataOffset + offset;
    var remain = len - offset;
    if (remain >= 16) {
      buf[at] ^= (o0 >>> 24) & 0xff; buf[at + 1] ^= (o0 >>> 16) & 0xff; buf[at + 2] ^= (o0 >>> 8) & 0xff; buf[at + 3] ^= o0 & 0xff;
      buf[at + 4] ^= (o1 >>> 24) & 0xff; buf[at + 5] ^= (o1 >>> 16) & 0xff; buf[at + 6] ^= (o1 >>> 8) & 0xff; buf[at + 7] ^= o1 & 0xff;
      buf[at + 8] ^= (o2 >>> 24) & 0xff; buf[at + 9] ^= (o2 >>> 16) & 0xff; buf[at + 10] ^= (o2 >>> 8) & 0xff; buf[at + 11] ^= o2 & 0xff;
      buf[at + 12] ^= (o3 >>> 24) & 0xff; buf[at + 13] ^= (o3 >>> 16) & 0xff; buf[at + 14] ^= (o3 >>> 8) & 0xff; buf[at + 15] ^= o3 & 0xff;
    } else {
      ks[0] = (o0 >>> 24) & 0xff; ks[1] = (o0 >>> 16) & 0xff; ks[2] = (o0 >>> 8) & 0xff; ks[3] = o0 & 0xff;
      ks[4] = (o1 >>> 24) & 0xff; ks[5] = (o1 >>> 16) & 0xff; ks[6] = (o1 >>> 8) & 0xff; ks[7] = o1 & 0xff;
      ks[8] = (o2 >>> 24) & 0xff; ks[9] = (o2 >>> 16) & 0xff; ks[10] = (o2 >>> 8) & 0xff; ks[11] = o2 & 0xff;
      ks[12] = (o3 >>> 24) & 0xff; ks[13] = (o3 >>> 16) & 0xff; ks[14] = (o3 >>> 8) & 0xff; ks[15] = o3 & 0xff;
      for (var n = 0; n < remain; n++) buf[at + n] ^= ks[n];
    }
    c3 = (c3 + 1) >>> 0;
    if (c3 === 0) c2 = (c2 + 1) >>> 0;
  }
}
self.onmessage = function (e) {
  var msg = e.data;
  try {
    var key = msg.key;
    if (!cachedAesKey || !cachedKey || key.length !== cachedKey.length) {
      cachedKey = new Uint8Array(key);
      cachedAesKey = expandAesKey(cachedKey);
    } else {
      var same = true;
      for (var i = 0; i < key.length; i++) if (key[i] !== cachedKey[i]) { same = false; break; }
      if (!same) { cachedKey = new Uint8Array(key); cachedAesKey = expandAesKey(cachedKey); }
    }
    if (msg.batch) {
      var counters = msg.counters;
      var lengths = msg.lengths;
      var buf = msg.data;
      var pos = 0;
      for (var idx = 0; idx < lengths.length; idx++) {
        var segLen = lengths[idx];
        aesCtr64InPlace(cachedAesKey, counters, idx * 16, buf, pos, segLen);
        pos += segLen;
      }
      self.postMessage({ id: msg.id, out: buf.buffer }, [buf.buffer]);
      return;
    }
    var counter = msg.counter;
    // msg.data 是主线程转移过来的 buffer 上的 Uint8Array 视图，直接解密返回（无多余拷贝）
    var data = msg.data;
    var out = aesCtr64(cachedAesKey, counter, data);
    self.postMessage({ id: msg.id, out: out.buffer }, [out.buffer]);
  } catch (err) {
    self.postMessage({ id: msg.id, error: String(err && err.message ? err.message : err) });
  }
};
`;

interface PendingJob {
  resolve: (out: Uint8Array<ArrayBuffer>) => void;
  reject: (cause: unknown) => void;
}

/** 常驻 Worker 句柄：decrypt / decryptBatch 并发安全（按 id 关联回包），dispose 终止线程；alive=false 表示线程已崩溃/终止 */
export interface AesWorkerHandle {
  readonly alive: boolean;
  decrypt: (key: Uint8Array, counter: Uint8Array, data: Uint8Array) => Promise<Uint8Array<ArrayBuffer>>;
  decryptBatch: (
    key: Uint8Array,
    counters: Uint8Array,
    lengths: Uint32Array,
    data: Uint8Array,
  ) => Promise<Uint8Array<ArrayBuffer>>;
  dispose: () => void;
}

/** 创建纯 JS AES-CTR Worker；环境不支持（SSR/Node 单测/构造失败）时返回 null，调用方回落主线程 */
export function createAesWorker(onCrash?: () => void): AesWorkerHandle | null {
  if (typeof Worker === "undefined" || typeof Blob === "undefined" || typeof URL?.createObjectURL !== "function") {
    return null;
  }
  let url: string | null = null;
  let worker: Worker;
  try {
    url = URL.createObjectURL(new Blob([AES_CTR_WORKER_SOURCE], { type: "text/javascript" }));
    worker = new Worker(url);
  } catch {
    if (url) URL.revokeObjectURL(url);
    return null;
  }
  const pending = new Map<number, PendingJob>();
  let seq = 0;
  let alive = true;
  const terminate = () => {
    alive = false;
    worker.terminate();
    // 脚本 Blob URL 用完即回收，防泄漏
    if (url) {
      URL.revokeObjectURL(url);
      url = null;
    }
  };
  worker.onmessage = (e: MessageEvent<{ id: number; out?: ArrayBuffer; error?: string }>) => {
    const job = pending.get(e.data.id);
    if (!job) return;
    pending.delete(e.data.id);
    if (e.data.error !== undefined) job.reject(new Error(e.data.error));
    else job.resolve(new Uint8Array(e.data.out!));
  };
  worker.onerror = () => {
    // 线程级异常：清空全部在途任务、终止线程、回收 URL，并通知宿主清掉单例引用以便下次重建或回落主线程
    for (const job of pending.values()) job.reject(new Error("AES worker crashed"));
    pending.clear();
    terminate();
    onCrash?.();
  };
  return {
    get alive() {
      return alive;
    },
    decrypt(key, counter, data) {
      if (!alive) return Promise.reject(new Error("AES worker crashed"));
      const id = ++seq;
      return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        // data 的 buffer 转移给 Worker（零拷贝往返）；但若是底层大 buffer 的子视图
        // （byteOffset/byteLength 不覆盖全 buffer），转移会 detach 整段大缓冲破坏调用方数据，
        // 此时先 slice 出独立副本再转移（0003 审查 P1-7）
        const wholeBuffer =
          data.byteOffset === 0 && data.byteLength === data.buffer.byteLength;
        const payload = wholeBuffer ? data : data.slice();
        worker.postMessage({ id, key, counter, data: payload }, [payload.buffer]);
      });
    },
    decryptBatch(key, counters, lengths, data) {
      if (!alive) return Promise.reject(new Error("AES worker crashed"));
      const id = ++seq;
      return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        const payload =
          data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data : data.slice();
        const cPayload =
          counters.byteOffset === 0 && counters.byteLength === counters.buffer.byteLength
            ? counters
            : counters.slice();
        const lPayload =
          lengths.byteOffset === 0 && lengths.byteLength === lengths.buffer.byteLength
            ? lengths
            : lengths.slice();
        worker.postMessage(
          { id, batch: true, key, counters: cPayload, lengths: lPayload, data: payload },
          [payload.buffer, cPayload.buffer, lPayload.buffer],
        );
      });
    },
    dispose() {
      for (const job of pending.values()) job.reject(new Error("AES worker disposed"));
      pending.clear();
      terminate();
    },
  };
}
