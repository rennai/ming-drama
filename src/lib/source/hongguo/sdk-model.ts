import type { QualityVariant } from "../types";

/**
 * 官方签名库线路的播放模型 → 可选档位（行为规格 docs/source-spec.md §12.10「模型 → 档位」）。
 * 纯函数，不联网：地址只做格式与主机白名单校验，公网校验由取链接口统一做。
 */

const MEDIA_HOSTS = ["qznovelvod.com", "fqnovelvod.com", "douyinvod.com"];

/** 上游编码名 → 本站编码；不认识返回 null */
export function codecOf(name: unknown): QualityVariant["codec"] | null {
  const codec = String(name ?? "").toLowerCase();
  if (/^(h264|avc|avc1)$/.test(codec)) return "h264";
  if (/^(hevc|h265|hvc1|hev1|bytevc1)$/.test(codec)) return "hevc";
  if (codec === "bytevc2") return "bytevc2";
  return null;
}

/** 画质标签：优先用上游的分辨率名（如 1080p），否则按短边像素；两边都没有就按 360P */
export function qualityLabel(definition: unknown, width: number, height: number): QualityVariant["quality"] {
  const named = parseInt(String(definition ?? ""), 10);
  const sides = [width, height].filter((side) => Number.isFinite(side) && side > 0);
  const lines =
    Number.isFinite(named) && named >= 200 ? named : sides.length ? Math.min(...sides) : 360;
  for (const floor of [1080, 720, 540, 480, 360] as const) if (lines >= floor) return `${floor}P`;
  return "360P";
}

/** 去掉上游的转义，再校验：HTTPS、不带用户信息、主机在视频 CDN 白名单内 */
export function cleanMediaUrl(raw: unknown): string | null {
  const url = String(raw ?? "")
    .replaceAll("\\/", "/")
    .replaceAll("\\u0026", "&")
    .replaceAll("&amp;", "&");
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const trusted = MEDIA_HOSTS.some((host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`));
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || (parsed.port && parsed.port !== "443") || !trusted) {
    return null;
  }
  return parsed.href;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** 浏览器只解得了 cenc（AES-CTR）。加密方式没写时先按可解处理：解密模块会按文件里的方案再核一次，不是 cenc 会明确报错 */
const isCenc = (method: unknown): boolean => {
  const name = String(method ?? "").trim().toLowerCase();
  return name === "" || name.startsWith("cenc");
};

/** 内容密钥：32 位十六进制，规范成小写 */
const contentKeyOf = (key: unknown): string | null => {
  const text = String(key ?? "").trim();
  return /^[0-9a-f]{32}$/i.test(text) ? text.toLowerCase() : null;
};

/**
 * 解析播放模型。contentKeys 与 video_list 顺序对应。
 * ByteVC2 档也保留（取链接口用它给出「此集无法在浏览器播放」的提示），由调用方按 isPlayableVariant 过滤。
 */
export function parseSdkModel(model: Record<string, unknown>, contentKeys: readonly string[]): QualityVariant[] {
  const list = model.video_list;
  const streams: unknown[] = Array.isArray(list) ? list : isRecord(list) ? Object.values(list) : [];
  const variants: QualityVariant[] = [];
  const seen = new Set<string>();
  streams.forEach((stream, index) => {
    if (!isRecord(stream)) return;
    const meta = isRecord(stream.video_meta) ? stream.video_meta : {};
    const codec = codecOf(meta.codec_type);
    if (!codec) return;
    const info = isRecord(stream.encrypt_info) ? stream.encrypt_info : {};
    const encrypted = Boolean(info.encrypt);
    const key = encrypted && isCenc(info.encryption_method) ? contentKeyOf(contentKeys[index]) : null;
    const backups = Array.isArray(stream.backup_url) ? stream.backup_url : [stream.backup_url];
    // 主地址不合规时退到备用地址；再留一个合规的备用地址，取流时主地址慢就用它（行为规格 §13.3）
    const candidates = [stream.main_url, ...backups].map(cleanMediaUrl).filter((candidate): candidate is string => candidate !== null);
    const url = candidates[0];
    if (!url || seen.has(url)) return;
    const backupUrl = candidates[1];
    seen.add(url);
    const width = Number(meta.vwidth) || 0;
    const height = Number(meta.vheight) || 0;
    const size = Number(meta.size);
    variants.push({
      quality: qualityLabel(meta.definition, width, height),
      codec,
      width,
      height,
      encrypted,
      ...(key ? { key } : {}),
      ...(backupUrl ? { backupUrl } : {}),
      url,
      ...(Number.isFinite(size) && size > 0 ? { size } : {}),
    });
  });
  // 高画质在前；同为明文时 H.264 优先
  return variants.sort(
    (a, b) =>
      parseInt(b.quality, 10) - parseInt(a.quality, 10) ||
      Number(a.encrypted) - Number(b.encrypted) ||
      (a.codec === "h264" ? -1 : 1) - (b.codec === "h264" ? -1 : 1),
  );
}
