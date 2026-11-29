import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decryptCencMp4, inspectCenc } from "@/lib/media/cenc";
import { samplesOf } from "./cenc-fixture";
import { FFMPEG_CLEAR, FFMPEG_ENCRYPTED, FFMPEG_FRAGMENT_CLEAR, FFMPEG_FRAGMENTED, FFMPEG_KEY } from "./cenc-ffmpeg-fixture";

/**
 * 用 ffmpeg 独立生成的加密样本印证解密模块（行为规格 docs/source-spec.md §13.3）。
 * ffmpeg 是另一套实现，它怎么加密我们管不着；解密后每条轨的样本必须与明文文件的样本逐字节相同。
 * 本机装了 ffmpeg 时，再追加「完整解码并逐帧比对」的印证；没装也不影响前面的断言。
 */

const KEY = Uint8Array.from(FFMPEG_KEY.match(/../g)!, (pair) => Number.parseInt(pair, 16));
/** 每条轨的全部样本 */
const samplesOfEachTrack = (bytes: Uint8Array) => samplesOf(bytes).map((list) => list.map((sample) => Buffer.from(sample)));

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/** 完整解码，得到每一路的逐帧摘要（只取帧内容的哈希，与时间戳无关） */
const frameDigests = (bytes: Uint8Array): string[] => {
  const dir = mkdtempSync(join(tmpdir(), "mingdrama-cenc-"));
  try {
    const file = join(dir, "video.mp4");
    writeFileSync(file, bytes);
    const output = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0", "-f", "framemd5", "-"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const perStream = new Map<number, string[]>();
    for (const line of output.toString().split("\n")) {
      if (!line.trim() || line.startsWith("#")) continue;
      const fields = line.split(",");
      const stream = Number(fields[0]);
      perStream.set(stream, [...(perStream.get(stream) ?? []), fields.at(-1)!.trim()]);
    }
    return [...perStream.entries()].sort(([a], [b]) => a - b).map(([, hashes]) => hashes.join(","));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe("ffmpeg 独立生成的加密样本", () => {
  it("普通 MP4（数据区在前、视频子样本加密、saiz 规范顺序）：两条轨都解密，样本与明文文件逐字节一致", async () => {
    expect(inspectCenc(FFMPEG_ENCRYPTED)).toMatchObject({ fragmented: false, scheme: "cenc", samples: 12 });
    const plain = await decryptCencMp4(FFMPEG_ENCRYPTED, KEY);
    expect(samplesOfEachTrack(FFMPEG_CLEAR).map((list) => list.length)).toEqual([6, 6]); // 钉住夹具：视频 6 帧、音频 6 帧
    expect(samplesOfEachTrack(plain)).toEqual(samplesOfEachTrack(FFMPEG_CLEAR));
    if (hasFfmpeg) expect(frameDigests(plain)).toEqual(frameDigests(FFMPEG_CLEAR));
  });

  it("分片 MP4（每条轨各占一个分片头，共三片）：两条轨都解密，样本与其明文文件逐字节一致", async () => {
    expect(inspectCenc(FFMPEG_FRAGMENTED)).toMatchObject({ fragmented: true, scheme: "cenc", samples: 12 });
    const plain = await decryptCencMp4(FFMPEG_FRAGMENTED, KEY);
    expect(samplesOfEachTrack(FFMPEG_FRAGMENT_CLEAR).map((list) => list.length)).toEqual([6, 6]); // 钉住夹具：视频 6 帧、音频 6 帧
    expect(samplesOfEachTrack(plain)).toEqual(samplesOfEachTrack(FFMPEG_FRAGMENT_CLEAR));
    if (hasFfmpeg) expect(frameDigests(plain)).toEqual(frameDigests(FFMPEG_FRAGMENT_CLEAR));
  });

  it("用错密钥不会「假装成功」：解出来的样本与明文不同", async () => {
    const plain = await decryptCencMp4(FFMPEG_ENCRYPTED, Uint8Array.from(KEY, (byte) => byte ^ 0xff));
    expect(samplesOfEachTrack(plain)).not.toEqual(samplesOfEachTrack(FFMPEG_CLEAR));
  });
});
