import { afterEach, describe, expect, it, vi } from "vitest";
import { aesCtr64, expandAesKey } from "@/lib/media/aes-ctr";
import { CencError, MAX_MEDIA_BYTES, decryptCencMp4, fetchEncryptedMedia, inspectCenc } from "@/lib/media/cenc";
import { AES_CTR_WORKER_SOURCE, createAesWorker } from "@/lib/media/cenc-worker";
import { KEY, buildCenc, buildClearTwin, pseudo, type FixtureOptions, type FixtureTrack } from "./cenc-fixture";

/**
 * CENC（cenc 方案）加密 MP4 的本地解密（行为规格 docs/source-spec.md §13）。
 * 夹具由 tests/unit/cenc-fixture.ts 按规范独立搭出、用 node:crypto 加密；解密结果必须与「明文对照文件」逐字节一致。
 */

type Pair = [number, number];

/** 让出事件循环用的通道替身：记录两端有没有关闭 */
type FakeChannel = {
  port1: { onmessage: null | (() => void); close: ReturnType<typeof vi.fn> };
  port2: { postMessage: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
};

/** 一条轨：样本是可复现的伪随机字节，大小各不相同 */
const track = (handler: "vide" | "soun", count: number, perChunk: number, extra: Partial<FixtureTrack> = {}): FixtureTrack => ({
  handler,
  format: handler === "vide" ? "hvc1" : "mp4a",
  samples: Array.from({ length: count }, (_value, index) => pseudo(`${handler}-${index}`, 60 + ((index * 37) % 240))),
  chunks: Array.from({ length: Math.ceil(count / perChunk) }, (_value, index) => Math.min(perChunk, count - index * perChunk)),
  ...extra,
});

/** 视频轨 7 个样本（3 个一块）+ 音频轨 10 个样本（4 个一块） */
const twoTracks = (): FixtureTrack[] => [track("vide", 7, 3), track("soun", 10, 4)];

/** 每个样本拆成两段子样本：明文 20 字节 + 受保护若干，再接明文 5 字节 + 受保护若干 */
const withSubs = (item: FixtureTrack): FixtureTrack => ({
  ...item,
  subs: item.samples.map((sample): Pair[] => {
    const first = Math.floor(sample.length / 3);
    return [
      [20, first],
      [5, sample.length - 25 - first],
    ];
  }),
});

const sampleBytes = (tracks: FixtureTrack[]) => tracks.flatMap((item) => item.samples).reduce((sum, sample) => sum + sample.length, 0);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** 解密并断言输出与明文对照文件逐字节一致；返回加密概况 */
const roundTrip = async (options: FixtureOptions) => {
  const encrypted = buildCenc(options);
  const twin = buildClearTwin(options);
  expect(encrypted).not.toEqual(twin); // 确实是加密过的
  const plain = await decryptCencMp4(encrypted, KEY);
  expect(plain).toEqual(twin);
  return inspectCenc(encrypted);
};

/** 取出被拒绝时的错误码；没被拒绝返回 null */
const codeOf = async (work: Promise<unknown>): Promise<string | null> => {
  try {
    await work;
    return null;
  } catch (error) {
    return error instanceof CencError ? error.code : `不是 CencError：${String(error)}`;
  }
};

describe("文件形态：解密结果与明文对照文件逐字节一致", () => {
  it("普通 MP4、视频 + 音频两条轨、每样本 IV 在 senc 里（线上的实际形态）：两条轨都解密", async () => {
    const tracks = twoTracks();
    const info = await roundTrip({ tracks });
    expect(info).toEqual({ fragmented: false, scheme: "cenc", samples: 17, encryptedBytes: sampleBytes(tracks) });
  });

  it("只有视频轨加密、音频轨本来是明文的文件：只动加密的那条轨", async () => {
    const [video, audio] = twoTracks() as [FixtureTrack, FixtureTrack];
    const info = await roundTrip({ tracks: [video, { ...audio, plain: true }] });
    expect(info?.samples).toBe(7);
  });

  it("tenc 保留字段 1 个字节（规范写法）与 2 个字节（实测写法）都能读", async () => {
    await roundTrip({ tracks: twoTracks(), tencReserved: 1 });
    await roundTrip({ tracks: twoTracks(), tencReserved: 2 });
  });

  it("每样本 IV 在 saiz + saio 里：规范的字段顺序，带子样本表；saio 只给第一个偏移（其余连续排列）或每条给一个偏移都行", async () => {
    await roundTrip({ tracks: twoTracks().map(withSubs), iv: "saiz" });
    await roundTrip({ tracks: twoTracks().map(withSubs), iv: "saiz", offsetPerRecord: true });
  });

  it("saiz 把「默认长度」写在「条数」前面（线上文件的实际字节顺序）", async () => {
    const options: FixtureOptions = { tracks: twoTracks(), iv: "saiz-swapped" };
    const encrypted = buildCenc(options);
    // 钉住夹具本身：视频轨 7 个样本，写出来正是 08 00 00 00 07
    const saiz = Buffer.from(encrypted).indexOf("saiz");
    expect(saiz).toBeGreaterThan(0);
    expect(hex(encrypted.subarray(saiz + 8, saiz + 13))).toBe("0800000007");
    expect(await decryptCencMp4(encrypted, KEY)).toEqual(buildClearTwin(options));
  });

  it("子样本加密：只解受保护的部分，明文段原样保留", async () => {
    const tracks = twoTracks().map(withSubs);
    const info = await roundTrip({ tracks });
    expect(info?.encryptedBytes).toBe(sampleBytes(tracks) - 17 * 25);
  });

  it("每样本 IV 是 16 字节；常量 IV（tenc 版本 1）8 字节与 16 字节都行", async () => {
    await roundTrip({ tracks: twoTracks(), ivSize: 16 });
    await roundTrip({ tracks: twoTracks(), iv: "constant", ivSize: 16 });
    await roundTrip({ tracks: twoTracks(), iv: "constant", ivSize: 8 });
  });

  it("stz2 的三种字段宽度、co64 的 64 位分块偏移、多行 stsc、64 位长度的 mdat、moov 下的 pssh", async () => {
    // stz2 字段最窄只有 4 位：样本必须小于 16 字节
    const small = (handler: "vide" | "soun"): FixtureTrack => ({
      ...track(handler, 9, 4),
      samples: Array.from({ length: 9 }, (_value, index) => pseudo(`small-${handler}-${index}`, 5 + index)),
    });
    for (const sizes of ["stz2-4", "stz2-8", "stz2-16", "stsz"] as const) {
      const info = await roundTrip({ tracks: [small("vide"), small("soun")], sizes, offsets: "co64", largeMdat: true, pssh: true });
      expect(info?.samples, sizes).toBe(18);
    }
  });

  it("分片 MP4：moof/mdat 交替、多片两轨、基准是 moof 起点；同一条轨拆成两段、第二段不给数据偏移", async () => {
    const info = await roundTrip({ tracks: twoTracks().map(withSubs), fragments: [3, 1], splitRun: true, pssh: true });
    expect(info?.fragmented).toBe(true);
  });

  it("分片 MP4：tfhd 显式给出基准偏移；基准写成 0（写出时位置未定）时按本片 moof 的起点算", async () => {
    await roundTrip({ tracks: twoTracks(), fragments: [4], fragmentBase: "explicit" });
    // 辅助信息的偏移与样本数据用同一个基准
    await roundTrip({ tracks: twoTracks().map(withSubs), fragments: [4], fragmentBase: "explicit", iv: "saiz" });
    await roundTrip({ tracks: twoTracks(), fragments: [4], fragmentBase: "explicit-zero" });
  });

  it("分片 MP4：旧写法不给基准，后面的轨接着前面那条轨的数据末尾（每片重新算）", async () => {
    await roundTrip({ tracks: twoTracks(), fragments: [2, 5], fragmentBase: "legacy" });
  });

  it("分片 MP4：每样本 IV 在 saiz + saio 里（偏移相对 moof 起点）；常量 IV", async () => {
    await roundTrip({ tracks: twoTracks().map(withSubs), fragments: [3], iv: "saiz" });
    await roundTrip({ tracks: twoTracks(), fragments: [3], iv: "constant" });
  });

  it("解密后的标记：条目类型恢复成原始格式，加密相关的盒变成同大小的 free，文件长度不变", async () => {
    const guarded = {
      senc: ["encv", "enca", "sinf", "senc", "pssh"],
      saiz: ["encv", "enca", "sinf", "saiz", "saio", "pssh"],
    } as const;
    for (const iv of ["senc", "saiz"] as const) {
      const encrypted = buildCenc({ tracks: twoTracks(), pssh: true, iv });
      const plain = Buffer.from(await decryptCencMp4(encrypted, KEY));
      const before = Buffer.from(encrypted).toString("latin1");
      const after = plain.toString("latin1");
      expect(plain.length).toBe(encrypted.length);
      for (const type of guarded[iv]) {
        expect(before.includes(type), `${iv}：加密前有 ${type}`).toBe(true);
        expect(after.includes(type), `${iv}：解密后没有 ${type}`).toBe(false);
      }
      expect(after.match(/free/g)?.length ?? 0).toBeGreaterThan(before.match(/free/g)?.length ?? 0);
    }
  });

  it("没有受保护的轨：概况为 null，解密原样返回", async () => {
    const options: FixtureOptions = { tracks: twoTracks().map((item) => ({ ...item, plain: true })) };
    const clear = buildCenc(options);
    expect(clear).toEqual(buildClearTwin(options));
    expect(inspectCenc(clear)).toBeNull();
    expect(await decryptCencMp4(clear, KEY)).toEqual(clear);
  });
});

describe("明确拒绝的形态", () => {
  it("加密方案不是 cenc（cbcs、cbc1、cens）：WebCrypto 没有对应的原始分组密码", async () => {
    for (const scheme of ["cbcs", "cbc1", "cens"]) {
      const encrypted = buildCenc({ tracks: twoTracks(), scheme });
      await expect(decryptCencMp4(encrypted, KEY)).rejects.toThrow(new CencError("CENC_UNSUPPORTED", `加密方案 ${scheme}`));
    }
  });

  it("分块图样加密（只加密一部分块）：有没有子样本表都不支持", async () => {
    for (const subs of [undefined, withSubs(track("vide", 5, 2)).subs]) {
      const encrypted = buildCenc({ tracks: [{ ...track("vide", 5, 2), subs }], pattern: [1, 9] });
      await expect(decryptCencMp4(encrypted, KEY)).rejects.toThrow(
        new CencError("CENC_UNSUPPORTED", "分块图样加密（只加密一部分块）"),
      );
    }
  });

  it("密钥长度不是 16、24、32 字节", async () => {
    const encrypted = buildCenc({ tracks: twoTracks() });
    for (const length of [0, 8, 15, 17]) {
      await expect(decryptCencMp4(encrypted, new Uint8Array(length)), String(length)).rejects.toThrow(new CencError("CENC_BAD_KEY"));
    }
  });

  it("senc 里的 IV 条数少于样本数", async () => {
    const encrypted = buildCenc({ tracks: twoTracks(), ivCount: 4 });
    await expect(decryptCencMp4(encrypted, KEY)).rejects.toThrow(new CencError("CENC_MALFORMED", "每样本 IV 的条数少于样本数"));
  });

  it("saiz 与 saio 的条数对不上（偏移不止一个、又少于样本数）", async () => {
    const encrypted = buildCenc({ tracks: twoTracks(), iv: "saiz", offsetPerRecord: true });
    const saio = Buffer.from(encrypted).indexOf("saio");
    const broken = Uint8Array.from(encrypted);
    broken.set([0, 0, 0, 3], saio + 8); // 视频轨 7 条辅助信息，saio 只给 3 个偏移
    await expect(decryptCencMp4(broken, KEY)).rejects.toThrow(new CencError("CENC_MALFORMED", "saiz 与 saio 条数不一致"));
  });

  it("saiz 的长度与它声明的条数对不上", async () => {
    const encrypted = buildCenc({ tracks: twoTracks(), iv: "saiz" });
    const saiz = Buffer.from(encrypted).indexOf("saiz");
    const broken = Uint8Array.from(encrypted);
    broken.set([0, 0, 0, 5], saiz + 8); // 条数写成 5，盒里却仍是 7 条的长度
    await expect(decryptCencMp4(broken, KEY)).rejects.toThrow(new CencError("CENC_MALFORMED", "saiz 长度异常"));
  });

  it("样本位置落到了数据区之外：报结构错误、一个字节都不动（否则会把文件头解坏）", async () => {
    const encrypted = buildCenc({ tracks: twoTracks() });
    const stco = Buffer.from(encrypted).indexOf("stco");
    const broken = Uint8Array.from(encrypted);
    broken.set([0, 0, 0, 100], stco + 12); // 视频轨第一个分块被指到了 moov 里
    await expect(decryptCencMp4(broken, KEY)).rejects.toThrow(new CencError("CENC_MALFORMED", "样本数据不在数据区里"));
  });

  it("文件被截断、缺 moov、内容残缺时报结构错误", async () => {
    const encrypted = buildCenc({ tracks: twoTracks() });
    expect(await codeOf(decryptCencMp4(encrypted.subarray(0, encrypted.length - 300), KEY))).toBe("CENC_MALFORMED");
    await expect(decryptCencMp4(new Uint8Array(16), KEY)).rejects.toThrow(new CencError("CENC_MALFORMED", "文件里没有 moov"));
    // moov 自称 64 字节，文件里只有 12 字节
    const truncated = new Uint8Array([0, 0, 0, 64, 0x6d, 0x6f, 0x6f, 0x76, 0, 0, 0, 8]);
    expect(() => inspectCenc(truncated)).toThrow(CencError);
  });
});

describe("进度与取消", () => {
  it("进度从 0 单调递增到 1，每批样本报告一次", async () => {
    const seen: number[] = [];
    await decryptCencMp4(buildCenc({ tracks: [track("vide", 600, 40)] }), KEY, { onProgress: (ratio) => seen.push(ratio) });
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(1);
    expect(seen).toHaveLength(6); // 600 个样本每 128 个一批：开头 1 次 + 每批 1 次
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
  });

  it("分批之间让出事件循环用的通道用完即关：不留下让 Node 进程退不出去的句柄", async () => {
    const created: FakeChannel[] = [];
    vi.stubGlobal(
      "MessageChannel",
      class {
        port1 = { onmessage: null as null | (() => void), close: vi.fn() };
        port2 = { postMessage: vi.fn(() => queueMicrotask(() => this.port1.onmessage?.())), close: vi.fn() };
        constructor() {
          created.push(this);
        }
      },
    );
    try {
      await decryptCencMp4(buildCenc({ tracks: [track("vide", 600, 40)] }), KEY);
    } finally {
      vi.unstubAllGlobals();
    }
    // 600 个样本每 128 个一批，中间让出 4 次
    expect(created).toHaveLength(4);
    for (const channel of created) {
      expect(channel.port2.postMessage).toHaveBeenCalledTimes(1);
      expect(channel.port1.close).toHaveBeenCalledTimes(1);
      expect(channel.port2.close).toHaveBeenCalledTimes(1);
    }
  });

  it("中途取消：立即停止并抛出取消错误", async () => {
    const controller = new AbortController();
    const work = decryptCencMp4(buildCenc({ tracks: [track("vide", 600, 40)] }), KEY, {
      signal: controller.signal,
      onProgress: (ratio) => {
        if (ratio > 0.3) controller.abort();
      },
    });
    await expect(work).rejects.toMatchObject({ name: "AbortError" });
  });

  it("不动调用方传入的数据", async () => {
    const encrypted = buildCenc({ tracks: twoTracks() });
    const before = Uint8Array.from(encrypted);
    await decryptCencMp4(encrypted, KEY);
    expect(encrypted).toEqual(before);
  });
});

describe("取流并解密", () => {
  const MEDIA_URL = "https://v.qznovelvod.com/a.mp4";
  const BACKUP_URL = "https://v26.qznovelvod.com/a.mp4";
  /** 当前替身上的 fetch（每个用例各自 stub） */
  const fetchMock0 = () => vi.mocked(fetch);
  const streamOf = (bytes: Uint8Array, chunkSize: number) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += chunkSize) controller.enqueue(bytes.subarray(at, Math.min(bytes.length, at + chunkSize)));
        controller.close();
      },
    });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("不带 Referer、不带 Cookie 取流；进度前 90% 是下载、后 10% 是解密；得到 video/mp4 的文件", async () => {
    const options: FixtureOptions = { tracks: twoTracks() };
    const encrypted = buildCenc(options);
    const fetchMock = vi.fn(async () =>
      new Response(streamOf(encrypted, 300), { headers: { "content-length": String(encrypted.length) } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const seen: number[] = [];
    const blob = await fetchEncryptedMedia(MEDIA_URL, KEY, { onProgress: (ratio) => seen.push(ratio) });
    expect(fetchMock).toHaveBeenCalledWith(MEDIA_URL, {
      referrerPolicy: "no-referrer",
      credentials: "omit",
      signal: expect.any(AbortSignal),
    });
    expect(blob.type).toBe("video/mp4");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(buildClearTwin(options));
    // 每收到一块上报一次；最后一块时下载进度正好到 0.9
    expect(seen.filter((ratio) => ratio < 0.9)).toHaveLength(Math.ceil(encrypted.length / 300) - 1);
    expect(seen.at(-1)).toBe(1);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
  });

  it("有备用地址：主地址很快下完时不会去碰备用地址", async () => {
    const options: FixtureOptions = { tracks: twoTracks() };
    const encrypted = buildCenc(options);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(streamOf(encrypted, 300), { headers: { "content-length": String(encrypted.length) } })),
    );
    const blob = await fetchEncryptedMedia(MEDIA_URL, KEY, { backupUrl: BACKUP_URL });
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(buildClearTwin(options));
    expect(fetchMock0()).toHaveBeenCalledTimes(1);
  });

  it("有备用地址：主地址迟迟下不完，1.2 秒后同时向备用地址要，谁先下完用谁，另一路中止", async () => {
    vi.useFakeTimers();
    try {
      const encrypted = buildCenc({ tracks: twoTracks() });
      const calls: Array<{ url: string; signal: AbortSignal }> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit) => {
          calls.push({ url, signal: init.signal as AbortSignal });
          // 主地址一直卡着不下发数据；备用地址立刻给
          if (url === MEDIA_URL) return new Response(new ReadableStream<Uint8Array>({ start() {} }), { headers: { "content-length": String(encrypted.length) } });
          return new Response(streamOf(encrypted, 300), { headers: { "content-length": String(encrypted.length) } });
        }),
      );
      const seen: number[] = [];
      const work = fetchEncryptedMedia(MEDIA_URL, KEY, { backupUrl: BACKUP_URL, onProgress: (ratio) => seen.push(ratio) });
      await vi.advanceTimersByTimeAsync(500);
      expect(calls.map((call) => call.url)).toEqual([MEDIA_URL]); // 还在等主地址
      await vi.advanceTimersByTimeAsync(800);
      const blob = await work;
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(buildClearTwin({ tracks: twoTracks() }));
      expect(calls.map((call) => call.url)).toEqual([MEDIA_URL, BACKUP_URL]);
      expect(calls[0]!.signal.aborted).toBe(true); // 输的那一路被中止
      expect(seen.at(-1)).toBe(1);
      expect([...seen].sort((a, b) => a - b)).toEqual(seen); // 进度不倒退
    } finally {
      vi.useRealTimers();
    }
  });

  it("有备用地址：主地址直接失败时立刻改要备用地址，不等", async () => {
    const encrypted = buildCenc({ tracks: twoTracks() });
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        return url === MEDIA_URL ? new Response("nope", { status: 403 }) : new Response(streamOf(encrypted, 300));
      }),
    );
    const blob = await fetchEncryptedMedia(MEDIA_URL, KEY, { backupUrl: BACKUP_URL });
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(buildClearTwin({ tracks: twoTracks() }));
    expect(urls).toEqual([MEDIA_URL, BACKUP_URL]);
  });

  it("有备用地址但两边都失败：报主地址的失败原因", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => new Response("nope", { status: url === MEDIA_URL ? 403 : 500 })),
    );
    await expect(fetchEncryptedMedia(MEDIA_URL, KEY, { backupUrl: BACKUP_URL })).rejects.toThrow(new CencError("CENC_FETCH", "HTTP 403"));
  });

  it("没有 Content-Length 时不报下载进度，解密进度照报", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(streamOf(buildCenc({ tracks: twoTracks() }), 300))));
    const seen: number[] = [];
    await fetchEncryptedMedia(MEDIA_URL, KEY, { onProgress: (ratio) => seen.push(ratio) });
    expect(seen[0]).toBe(0.9);
    expect(seen.at(-1)).toBe(1);
    expect(seen.every((ratio) => ratio >= 0.9)).toBe(true);
  });

  it("HTTP 非 2xx、空正文、网络异常分别报取流错误", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 403 })));
    await expect(fetchEncryptedMedia(MEDIA_URL, KEY)).rejects.toThrow(new CencError("CENC_FETCH", "HTTP 403"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(0))));
    await expect(fetchEncryptedMedia(MEDIA_URL, KEY)).rejects.toThrow(new CencError("CENC_FETCH", "空正文"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    await expect(fetchEncryptedMedia(MEDIA_URL, KEY)).rejects.toThrow(new CencError("CENC_FETCH", "fetch failed"));
  });

  it("调用方自己取消时原样抛出取消错误，不算取流失败", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("已取消", "AbortError");
      }),
    );
    await expect(fetchEncryptedMedia(MEDIA_URL, KEY, { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("超过大小上限就中止：声明的长度超标时一个字节都不读；没声明时读到超限为止", async () => {
    expect(MAX_MEDIA_BYTES).toBe(256 * 1024 * 1024);
    let pulled = 0;
    const endless = () =>
      new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled++;
          controller.enqueue(new Uint8Array(1024));
        },
      });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(endless(), { headers: { "content-length": "4096" } })));
    expect(await codeOf(fetchEncryptedMedia(MEDIA_URL, KEY, { maxBytes: 3000 }))).toBe("CENC_FETCH");
    expect(pulled).toBeLessThan(2); // 声明的长度已超标：至多预取一块就停，不往下读

    vi.stubGlobal("fetch", vi.fn(async () => new Response(endless())));
    expect(await codeOf(fetchEncryptedMedia(MEDIA_URL, KEY, { maxBytes: 3000 }))).toBe("CENC_FETCH");
    expect(pulled).toBeGreaterThan(0);
    expect(pulled).toBeLessThan(8); // 读到超限就停，不会把无穷的流读完
  });
});

describe("非安全上下文降级（局域网 HTTP 缺少 crypto.subtle）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("纯 JS AES-CTR 与原生 WebCrypto 逐字节一致：覆盖 128/192/256 位密钥、非对齐长度与低 64 位回绕", async () => {
    // 初始计数器的低 64 位逼近 2^64-1，使第 2 块触发低 64 位回绕且不向高 64 位进位
    const wrapCounter = Uint8Array.from([
      0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0,
      0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe,
    ]);
    const counterSnapshot = Uint8Array.from(wrapCounter);
    const lengths = [0, 1, 15, 16, 17, 63, 64, 137];

    for (const keyLen of [16, 24, 32] as const) {
      const key = new Uint8Array(pseudo(`aes-key-${keyLen}`, keyLen));
      const subtleKey = await crypto.subtle.importKey("raw", key, "AES-CTR", false, ["decrypt"]);
      const jsKey = expandAesKey(key);
      for (const len of lengths) {
        const input = new Uint8Array(pseudo(`payload-${keyLen}-${len}`, len));
        const expected =
          len === 0
            ? new Uint8Array(0)
            : new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CTR", counter: wrapCounter, length: 64 }, subtleKey, input));
        const actual = aesCtr64(jsKey, wrapCounter, input);
        expect(actual, `AES-${keyLen * 8} len=${len}`).toEqual(expected);
      }
    }
    expect(wrapCounter).toEqual(counterSnapshot);
  });

  it("crypto.subtle 为 undefined 时，decryptCencMp4 自动降级到纯 JS 解密且逐字节一致", async () => {
    vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto), subtle: undefined });
    expect(globalThis.crypto.subtle).toBeUndefined();

    for (const options of [
      { tracks: twoTracks() },
      { tracks: twoTracks().map(withSubs) },
      { tracks: twoTracks(), ivSize: 16 },
      { tracks: twoTracks().map(withSubs), fragments: [3, 1], splitRun: true },
    ] satisfies FixtureOptions[]) {
      const encrypted = buildCenc(options);
      const plain = await decryptCencMp4(encrypted, KEY);
      expect(plain).toEqual(buildClearTwin(options));
    }
  });
});

/** inPlace 就地解密与 Worker 降级源码（0003 计划 §2.3） */
describe("inPlace 与纯 JS Worker", () => {
  const single = (): FixtureOptions => ({ tracks: [track("vide", 6, 3)] });

  it("inPlace: true 就地解密复用原 buffer，结果与默认模式逐字节一致", async () => {
    const options = single();
    const encrypted = buildCenc(options);
    const twin = buildClearTwin(options);
    const bytes = new Uint8Array(encrypted); // 独立副本，将就地被改写
    const out = await decryptCencMp4(bytes, KEY, { inPlace: true });
    // 复用原 buffer（零二次拷贝）
    expect(out.buffer).toBe(bytes.buffer);
    expect(Buffer.from(out).equals(Buffer.from(twin))).toBe(true);
    // 默认模式（inPlace: false）不动入参，结果一致
    const plain = await decryptCencMp4(encrypted, KEY);
    expect(Buffer.from(plain).equals(Buffer.from(twin))).toBe(true);
    expect(Buffer.from(plain).equals(Buffer.from(encrypted))).toBe(false);
  });

  it("fetchEncryptedMedia 走 inPlace 解密（对外默认约定不变）", async () => {
    const options = single();
    const encrypted = buildCenc(options);
    const twin = buildClearTwin(options);
    const fetchMock = vi.fn(async () => new Response(new Uint8Array(encrypted)));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const blob = await fetchEncryptedMedia("https://cdn.example/a.mp4", KEY);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      expect(Buffer.from(bytes).equals(Buffer.from(twin))).toBe(true);
      expect(blob.type).toBe("video/mp4");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("worker 源码与主线程纯 JS 实现逐字节等价（AES-128/192/256，防副本漂移）", () => {
    const sandboxSelf = { postMessage: () => {} };
    const sandbox = new Function(
      "self",
      `${AES_CTR_WORKER_SOURCE}; return { expandAesKey, aesCtr64 };`,
    )(sandboxSelf) as { expandAesKey: typeof expandAesKey; aesCtr64: typeof aesCtr64 };
    for (const keyLen of [16, 24, 32]) {
      const key = pseudo(`worker-key-${keyLen}`, keyLen);
      const counter = pseudo("worker-counter", 16);
      const data = pseudo("worker-data", 300);
      const expected = aesCtr64(expandAesKey(key), counter, data);
      const got = sandbox.aesCtr64(sandbox.expandAesKey(key), counter, data);
      expect(Buffer.from(got).equals(Buffer.from(expected))).toBe(true);
    }
  });
});

/** Worker 降级行为回归（0003 审查 P0-3 / P1-7） */
describe("AES Worker 行为", () => {
  it("worker onmessage 解密结果与主实现一致，输出长度等于输入长度（进度回调依赖）", async () => {
    const listeners = new Map<number, (msg: { id: number; out?: ArrayBuffer; error?: string }) => void>();
    const fakeSelf = {
      postMessage: (msg: { id: number; out?: ArrayBuffer; error?: string }) => listeners.get(msg.id)?.(msg),
      onmessage: null as ((e: { data: { id: number; key: Uint8Array; counter: Uint8Array; data: Uint8Array } }) => void) | null,
    };
    new Function("self", AES_CTR_WORKER_SOURCE)(fakeSelf);
    expect(typeof fakeSelf.onmessage).toBe("function");

    const key = pseudo("wk", 16);
    const counter = pseudo("wc", 16);
    const data = pseudo("wd", 128);
    const reply = new Promise<{ id: number; out?: ArrayBuffer; error?: string }>((resolve) => listeners.set(1, resolve));
    fakeSelf.onmessage!({ data: { id: 1, key, counter, data } });
    const msg = await reply;
    expect(msg.error).toBeUndefined();
    const got = new Uint8Array(msg.out!);
    const expected = aesCtr64(expandAesKey(key), counter, data);
    expect(Buffer.from(got).equals(Buffer.from(expected))).toBe(true);
    // 输出长度必须等于输入长度：decryptCencMp4 的进度累加依赖它
    expect(got.length).toBe(128);
  });

  it("decrypt 对 subarray 输入先拷贝再转移，不 detach 底层大 buffer（P1-7）", async () => {
    const posted: { transfer: Transferable[]; dataLen: number }[] = [];
    class FakeWorker {
      onmessage: ((e: { data: { id: number; out: ArrayBuffer } }) => void) | null = null;
      onerror: (() => void) | null = null;
      postMessage = (msg: { id: number; data: Uint8Array }, transfer: Transferable[]) => {
        posted.push({ transfer, dataLen: msg.data.byteLength });
        // 模拟 worker 回包（内容不重要，本次只考察 transfer 列表）
        this.onmessage?.({ data: { id: msg.id, out: new ArrayBuffer(msg.data.byteLength) } });
      };
      terminate = () => {};
    }
    vi.stubGlobal("Worker", FakeWorker);
    try {
      const handle = createAesWorker();
      expect(handle).toBeTruthy();
      const big = new Uint8Array(1024);
      const view = big.subarray(100, 164); // 底层大 buffer 的子视图
      const key = pseudo("sk", 16);
      const counter = pseudo("sc", 16);
      const out = await handle!.decrypt(key, counter, view);
      // 转移的是拷贝出的 64 字节独立副本，绝不是整段 1024 字节大 buffer
      const transferred = posted[0]!.transfer[0] as ArrayBuffer;
      expect(transferred).not.toBe(big.buffer);
      expect(transferred.byteLength).toBe(64);
      expect(posted[0]!.dataLen).toBe(64);
      // 原底层 buffer 未被破坏（mock 不 detach，但断言拷贝语义已生效）
      expect(big.byteLength).toBe(1024);
      expect(out.length).toBe(64);
      handle!.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/** 解密进度回归（0003 审查 P0-3）：Worker 模式 done 累加曾卡 0%，进度必须能走满 */
describe("解密进度回调", () => {
  it("onProgress 最终到达 1", async () => {
    const options: FixtureOptions = { tracks: [track("vide", 6, 3)] };
    const encrypted = buildCenc(options);
    let last = 0;
    let calls = 0;
    await decryptCencMp4(encrypted, KEY, {
      onProgress: (r) => {
        last = r;
        calls++;
      },
    });
    expect(last).toBe(1);
    expect(calls).toBeGreaterThan(1);
  });
});

describe("Phase 3 内存控峰与批量 Worker 解密", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("readBody 在声明 Content-Length 等于/大于/小于实际长度时均能正确返回完整字节", async () => {
    const options: FixtureOptions = { tracks: twoTracks() };
    const encrypted = buildCenc(options);
    const twin = buildClearTwin(options);
    const stream = () =>
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(encrypted.subarray(0, 120));
          c.enqueue(encrypted.subarray(120));
          c.close();
        },
      });

    for (const declared of [encrypted.length, encrypted.length + 50, encrypted.length - 50]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(stream(), { headers: { "content-length": String(declared) } })),
      );
      const blob = await fetchEncryptedMedia("https://cdn.example/prealloc.mp4", KEY);
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(twin);
    }
  });

  it("非安全上下文有 Worker 时，decryptCencMp4 按批合并 postMessage 且结果逐字节一致", async () => {
    vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto), subtle: undefined });
    const postedBatches: boolean[] = [];
    const fakeSelf = {
      postMessage: (_msg: unknown) => {},
      onmessage: null as ((e: { data: unknown }) => void) | null,
    };
    new Function("self", AES_CTR_WORKER_SOURCE)(fakeSelf);

    class FakeBatchWorker {
      onmessage: ((e: { data: { id: number; out?: ArrayBuffer; error?: string } }) => void) | null = null;
      onerror: (() => void) | null = null;
      postMessage = (msg: { id: number; batch?: boolean }) => {
        postedBatches.push(Boolean(msg.batch));
        fakeSelf.postMessage = (reply: unknown) => {
          queueMicrotask(() => this.onmessage?.({ data: reply as { id: number; out?: ArrayBuffer; error?: string } }));
        };
        fakeSelf.onmessage?.({ data: msg });
      };
      terminate = () => {};
    }
    vi.stubGlobal("Worker", FakeBatchWorker);

    const options: FixtureOptions = { tracks: twoTracks().map(withSubs) }; // 17 个样本（<128）应合并为 1 次 postMessage
    const encrypted = buildCenc(options);
    const plain = await decryptCencMp4(encrypted, KEY);
    expect(plain).toEqual(buildClearTwin(options));
    expect(postedBatches).toEqual([true]);
  });
});
