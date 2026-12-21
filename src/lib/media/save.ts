import { describeMediaError, fetchEncryptedMedia, keyFromHex } from "@/lib/media/cenc";

/** 要保存的一集：加密档带 key（浏览器先取流、在本机解密再存），否则直连保存 */
export interface SaveTarget {
  url: string;
  fileName: string;
  key?: string;
  /** 同一条流的备用地址：主地址慢时改用它 */
  backupUrl?: string;
}

export interface SaveMediaOptions {
  signal?: AbortSignal;
  revokeDelayMs?: number;
}

/**
 * 触发浏览器保存一集（播放页与详情页共用，行为规格 §13.5）。
 * 成功返回 null，失败返回给用户看的原因。onProgress 只在解密时收到 0–100。
 */
export async function saveMedia(
  target: SaveTarget,
  onProgress?: (percent: number) => void,
  opts?: SaveMediaOptions,
): Promise<string | null> {
  if (opts?.signal?.aborted) return "已取消";
  let href = target.url;
  let objectUrl = "";
  if (target.key) {
    const key = keyFromHex(target.key);
    if (!key) return "密钥格式不对，无法解密";
    try {
      const file = await fetchEncryptedMedia(target.url, key, {
        backupUrl: target.backupUrl,
        signal: opts?.signal,
        onProgress: (ratio) => onProgress?.(Math.round(ratio * 100)),
      });
      if (opts?.signal?.aborted) return "已取消";
      objectUrl = URL.createObjectURL(file);
      href = objectUrl;
    } catch (error) {
      if (opts?.signal?.aborted || (error as { name?: string })?.name === "AbortError") {
        return "已取消";
      }
      return describeMediaError(error);
    }
  }
  if (opts?.signal?.aborted) {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    return "已取消";
  }
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = target.fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 等浏览器开始读取之后再释放 Blob 地址
  if (objectUrl) window.setTimeout(() => URL.revokeObjectURL(objectUrl), opts?.revokeDelayMs ?? 60_000);
  return null;
}
