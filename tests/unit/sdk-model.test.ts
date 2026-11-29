import { describe, expect, it } from "vitest";
import { codecOf, parseSdkModel, qualityLabel } from "@/lib/source/hongguo/sdk-model";
import { isPlayableVariant } from "@/lib/source/types";
import { selectVariant } from "@/lib/quality";

/** 签名库线路的播放模型 → 档位（行为规格 docs/source-spec.md §12.10） */

const KEY = "ca7de25fdfa1a3f5307f11e2fec9ff9e";
const CDN = "https://v95-reading-video.qznovelvod.com/video.mp4";

/** 取自真实模型的结构（数值做了缩写） */
const model = {
  status: 10,
  video_duration: 66.6,
  video_list: [
    { main_url: `${CDN}?1080`, backup_url: "https://v26-reading-video.qznovelvod.com/848647ec9", video_meta: { definition: "1080p", codec_type: "bytevc1", vwidth: 1080, vheight: 1924, size: 6335959 }, encrypt_info: { encrypt: true, kid: "6af0", spade_a: "AAAA" } },
    { main_url: `${CDN}?720`, backup_url: "https://evil.example.com/not-a-cdn", video_meta: { definition: "720p", codec_type: "bytevc1", vwidth: 720, vheight: 1282, size: 3705817 }, encrypt_info: { encrypt: true, kid: "6af0", spade_a: "AAAA" } },
    { main_url: `${CDN}?480`, video_meta: { definition: "480p", codec_type: "bytevc1", vwidth: 480, vheight: 854 }, encrypt_info: { encrypt: true, kid: "6af0", spade_a: "AAAA" } },
    { main_url: `${CDN}?360h264`, video_meta: { definition: "360p", codec_type: "h264", vwidth: 360, vheight: 640 }, encrypt_info: { encrypt: false } },
  ],
};

describe("模型 → 档位", () => {
  it("真实形态：加密档带密钥，画质从高到低", () => {
    const variants = parseSdkModel(model, [KEY, KEY, "", ""]);
    expect(variants.map((v) => [v.quality, v.codec, v.encrypted, v.key ?? null, v.size ?? null])).toEqual([
      ["1080P", "hevc", true, KEY, 6335959],
      ["720P", "hevc", true, KEY, 3705817],
      ["480P", "hevc", true, null, null],
      ["360P", "h264", false, null, null],
    ]);
    // 备用地址留给取流用：主地址慢时改用它；备用地址不合规时干脆不留
    expect(variants[0]?.backupUrl).toBe("https://v26-reading-video.qznovelvod.com/848647ec9");
    expect(variants[1]?.backupUrl).toBeUndefined();
    expect(variants[2]?.backupUrl).toBeUndefined();
  });

  it("浏览器可用 = 不是 ByteVC2，且要么明文、要么带密钥", () => {
    const variants = parseSdkModel(model, [KEY, KEY, "", ""]);
    expect(variants.map(isPlayableVariant)).toEqual([true, true, false, true]);
    expect(isPlayableVariant({ quality: "1080P", codec: "bytevc2", width: 0, height: 0, encrypted: false, url: "x" })).toBe(false);
  });

  it("密钥校验：加密方式不是 cenc、或密钥不是 32 位十六进制的加密档不带密钥（按不可播处理）；带空白与大小写的合格密钥规范成小写", () => {
    const stream = (method: string | undefined) => ({ main_url: CDN, video_meta: { codec_type: "bytevc1" }, encrypt_info: { encrypt: true, encryption_method: method } });
    const keysOf = (method: string | undefined, key: string) => parseSdkModel({ video_list: [stream(method)] }, [key])[0]?.key ?? null;
    expect(keysOf("cenc-aes-ctr", KEY)).toBe(KEY);
    expect(keysOf("CENC-AES-CTR", `  ${KEY.toUpperCase()} `)).toBe(KEY);
    expect(keysOf(undefined, KEY)).toBe(KEY); // 没写加密方式：先按可解处理，由解密模块按文件里的方案再核
    for (const bad of ["cbcs", "cbc1", "aes-cbc"]) expect(keysOf(bad, KEY), bad).toBeNull();
    for (const bad of ["", "abc", `${KEY}00`, KEY.slice(0, 31), `${KEY.slice(0, 30)}gg`, KEY.replaceAll("0", " ")]) {
      expect(keysOf("cenc-aes-ctr", bad), JSON.stringify(bad)).toBeNull();
    }
    expect(parseSdkModel({ video_list: [stream("cbcs")] }, [KEY]).map(isPlayableVariant)).toEqual([false]);
  });

  it("画质选择：自动取最高的可用档，固定档位缺档时从高到低回退", () => {
    const variants = parseSdkModel(model, [KEY, "", "", ""]);
    expect(selectVariant(variants, "auto").variant?.quality).toBe("1080P");
    // 固定档位缺档时从高到低回退：720P 没有密钥，退到更高的 1080P，并标记为非精确匹配
    expect(selectVariant(variants, "720P")).toEqual({ variant: variants[0], degraded: true });
    expect(selectVariant(variants, "1080P").degraded).toBe(false);
    expect(selectVariant(variants, "h264").variant?.codec).toBe("h264");
  });

  it("编码名映射；不认识的编码整条丢弃", () => {
    expect(codecOf("avc1")).toBe("h264");
    expect(codecOf("HEVC")).toBe("hevc");
    expect(codecOf("bytevc2")).toBe("bytevc2");
    expect(codecOf("av01")).toBeNull();
    expect(parseSdkModel({ video_list: [{ main_url: CDN, video_meta: { codec_type: "av01" }, encrypt_info: {} }] }, []).length).toBe(0);
  });

  it("画质标签：优先用上游的分辨率名，否则按短边，再否则 360P", () => {
    expect(qualityLabel("1080p", 0, 0)).toBe("1080P");
    expect(qualityLabel(undefined, 854, 480)).toBe("480P");
    expect(qualityLabel("unknown", 0, 0)).toBe("360P");
    expect(qualityLabel("sd", 1280, 720)).toBe("720P");
  });

  it("地址校验：去转义；非 HTTPS、带用户信息、非视频 CDN 一律不采用；主地址不行时退到备用地址", () => {
    const esc = parseSdkModel(
      { video_list: [{ main_url: `https:\\/\\/v.qznovelvod.com\\/a?x=1\\u0026y=2`, video_meta: { codec_type: "h264" }, encrypt_info: {} }] },
      [],
    );
    expect(esc[0]?.url).toBe("https://v.qznovelvod.com/a?x=1&y=2");
    for (const bad of ["http://v.qznovelvod.com/a", "https://u:p@v.qznovelvod.com/a", "https://qznovelvod.com.evil.com/a", "https://evil.com/a", "不是地址"]) {
      expect(parseSdkModel({ video_list: [{ main_url: bad, video_meta: { codec_type: "h264" }, encrypt_info: {} }] }, []), bad).toHaveLength(0);
    }
    const backup = parseSdkModel(
      { video_list: [{ main_url: "https://evil.com/a", backup_url: ["https://evil.com/b", CDN], video_meta: { codec_type: "h264" }, encrypt_info: {} }] },
      [],
    );
    expect(backup[0]?.url).toBe(CDN);
  });

  it("video_list 是对象时按值遍历；同一地址只保留一条", () => {
    const stream = { main_url: CDN, video_meta: { codec_type: "h264" }, encrypt_info: {} };
    expect(parseSdkModel({ video_list: { a: stream, b: stream } }, []).length).toBe(1);
    expect(parseSdkModel({}, []).length).toBe(0);
  });
});
