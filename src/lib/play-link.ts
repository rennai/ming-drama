import { selectVariant, type SelectVariantOptions } from "@/lib/quality";
import { isPlayableVariant, type PlayLinkResult, type QualityVariant } from "@/lib/source/types";

/**
 * 取链接口的响应体（行为规格 §13.5）：按请求的清晰度从取链结果里选一个档位。
 * 加密且带密钥的档位照常返回，密钥随地址交给浏览器，由浏览器取流、在本机解密；服务器不经手视频字节。
 */

export interface PlayLinkBody {
  /** 选中的档位的直链 */
  url: string;
  quality: string;
  codec: string;
  /** 选中的是加密流：浏览器要先解密 */
  encrypted: boolean;
  /** 加密流的内容密钥（32 位十六进制） */
  key?: string;
  /** 同一条流的备用地址：取流时主地址慢就改用它 */
  backupUrl?: string;
  /** 没选到想要的档位、退到了别的档位 */
  degraded: boolean;
  /** 浏览器可用的全部档位（带密钥的加密档在内；ByteVC2 与没密钥的加密档不在） */
  variants: QualityVariant[];
}

/** 取链接口返回给播放页的内容（票据由接口另行附上） */
export interface PlayLinkResponse extends PlayLinkBody {
  /** 这一集在浏览器里播不了 */
  unplayable?: boolean;
  unplayableReason?: string;
  ticket?: string;
}

export type ShapedPlayLink = { ok: true; body: PlayLinkBody } | { ok: false; reason: string };

/** 没有档位信息时，把主地址当作唯一档位 */
function pseudoVariant(link: PlayLinkResult): QualityVariant {
  return {
    quality: (link.quality || "360P") as QualityVariant["quality"],
    codec: (link.codec || "h264") as QualityVariant["codec"],
    width: 0,
    height: 0,
    encrypted: false,
    url: link.url,
  };
}

/**
 * 选档。一个能用的档位都没有时返回 ok=false（例如只剩没密钥的加密流）。
 * 选中加密档却没有密钥，同样按播不了处理——不让浏览器拿到一把解不开的锁。
 */
export function shapePlayLink(link: PlayLinkResult, quality: string, opts?: SelectVariantOptions): ShapedPlayLink {
  if (!link.url) return { ok: false, reason: link.unplayableReason ?? "该集无法在浏览器播放" };
  const known = link.variants.filter((v) => v.url && isPlayableVariant(v));
  const variants = known.length ? known : link.variants.length ? [] : [pseudoVariant(link)];
  if (!variants.length) return { ok: false, reason: "该集只有浏览器播不了的档位（加密流缺少密钥，或只有 ByteVC2 编码）" };
  const selection = selectVariant(variants, quality, opts);
  const picked = selection.variant ?? variants[0]!;
  if (picked.encrypted && !picked.key) return { ok: false, reason: "该集是加密流，但取链没有带回密钥，无法在本机解密" };
  return {
    ok: true,
    body: {
      url: picked.url,
      quality: picked.quality,
      codec: picked.codec,
      encrypted: picked.encrypted,
      ...(picked.encrypted && picked.key ? { key: picked.key } : {}),
      ...(picked.backupUrl ? { backupUrl: picked.backupUrl } : {}),
      degraded: selection.variant ? selection.degraded : true,
      variants,
    },
  };
}
