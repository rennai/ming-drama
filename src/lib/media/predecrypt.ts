"use client";

/**
 * 加密流下一集预解密单槽缓存（0003 计划 §2.3）：
 *  - 最多只保留 1 集（nextEp）的解密结果 `{ forUrl, blobUrl, file }` 与一个进行中的预取；
 *  - 存入新结果或调用 `discardPredecrypted()`（离开播放页）时立即 `URL.revokeObjectURL` + `abort()`；
 *  - 「所有权移交」语义：`takePredecrypted(url)` 把 Blob URL 的释放责任移交给调用方
 *    （`usePlaySource` 按它自己的替换/卸载时机 revoke），槽位随即清空、绝不负责任何误 revoke。
 */

export interface PredecryptedEntry {
  forUrl: string;
  blobUrl: string;
  file: Blob;
}

let slot: PredecryptedEntry | null = null;
let inflight: {
  forUrl: string;
  promise: Promise<Blob>;
  claim: () => void;
  abort: () => void;
} | null = null;

/** 只查不取：预解密结果是否已在槽里 */
export function peekPredecrypted(url: string): boolean {
  return slot?.forUrl === url;
}

/** 取走预解密结果（所有权移交：调用方负责在替换/卸载时 revoke blobUrl）；槽位清空 */
export function takePredecrypted(url: string): PredecryptedEntry | null {
  if (!slot || slot.forUrl !== url) return null;
  const taken = slot;
  slot = null;
  return taken;
}

/**
 * 接管正在进行中的同地址预解密任务：避免切集时后台预解密尚未完成、前景又重复下载解密同一集。
 * 接管后该任务不再写入预解密槽，生命周期与取消权移交调用方。
 */
export function takePredecryptInflight(
  url: string,
): { promise: Promise<Blob>; abort: () => void } | null {
  if (!inflight || inflight.forUrl !== url) return null;
  const taken = inflight;
  inflight = null;
  taken.claim();
  return { promise: taken.promise, abort: taken.abort };
}

/** 存入预解密结果：替换时立即 revoke 旧 Blob URL 并中止进行中的预取 */
export function storePredecrypted(entry: PredecryptedEntry): void {
  discardPredecrypted();
  slot = entry;
}

/** 清空槽位并中止进行中的预取（换剧/离开播放页时调用，防误 revoke：只释放仍归槽位所有的地址） */
export function discardPredecrypted(): void {
  if (inflight) {
    inflight.abort();
    inflight = null;
  }
  if (slot) {
    URL.revokeObjectURL(slot.blobUrl);
    slot = null;
  }
}

/** 启动一次后台预解密：同地址已在槽中或已在进行中时直接忽略；返回是否真正启动 */
export function startPredecrypt(
  url: string,
  key: Uint8Array,
  fetcher: (url: string, key: Uint8Array, signal: AbortSignal) => Promise<Blob>,
): boolean {
  if (peekPredecrypted(url)) return false;
  if (inflight?.forUrl === url) return false;
  // 换了预解密目标（如清晰度变化导致直链变化）：中止旧的、释放旧结果
  discardPredecrypted();
  const controller = new AbortController();
  let claimed = false;
  const promise = fetcher(url, key, controller.signal);
  const entry = {
    forUrl: url,
    promise,
    claim: () => {
      claimed = true;
    },
    abort: () => controller.abort(),
  };
  inflight = entry;
  promise
    .then((file) => {
      if (claimed || controller.signal.aborted) return;
      if (inflight === entry) inflight = null;
      storePredecrypted({ forUrl: url, blobUrl: URL.createObjectURL(file), file });
    })
    .catch(() => {
      if (inflight === entry) inflight = null;
    });
  return true;
}
