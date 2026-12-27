"use client";

import { useEffect, useMemo, useState } from "react";
import { describeMediaError, fetchEncryptedMedia, keyFromHex } from "@/lib/media/cenc";
import { takePredecrypted, takePredecryptInflight } from "@/lib/media/predecrypt";

/** 取链接口选中的档位里，播放器用得上的部分 */
export interface PlaySourceLink {
  url: string;
  /** 加密流：取回后在本机解密（行为规格 §13.5） */
  encrypted?: boolean;
  /** 加密流的内容密钥（32 位十六进制） */
  key?: string;
  /** 同一条流的备用地址：主地址慢时改用它 */
  backupUrl?: string;
}

export interface PlaySource {
  /** 交给 <video> 的地址：明文是直链，加密的是解密后的 Blob 地址；还没准备好时是空串 */
  src: string;
  /** 解密出来的文件本身（要交给软解库时用它，不必再绕成地址）；明文或还没解好时是 null */
  file: Blob | null;
  /** 解密进度（0–100）；null 表示当前不在解密 */
  progress: number | null;
  /** 当前阶段的进度；文件总长未知或接管预取时没有百分比。 */
  phase: "download" | "decrypt" | null;
  phasePercent: number | null;
  /** 解密失败的说明；空串表示没有失败 */
  error: string;
  /** 解密失败后重试 */
  retry: () => void;
}

/**
 * 把取链结果变成 <video> 能直接用的地址（行为规格 §13.5）。
 * 明文立即给出直链；加密档在开始播放后取流、解密，期间报告进度。
 * 换源时中止进行中的解密。解密结果的 Blob 地址只在两处释放：被新的一份替换时、离开页面时——
 * 所以留着的那份始终有效，换回原来那条地址可以直接用，不必重新解密。
 */
export function usePlaySource(link: PlaySourceLink | null, started: boolean): PlaySource {
  /** forUrl 记着解密结果对应哪条直链 */
  const [blob, setBlob] = useState<{ forUrl: string; url: string; file: Blob } | null>(null);
  const [progress, setProgress] = useState<{ forUrl: string; ratio: number } | null>(null);
  const [failure, setFailure] = useState<{ forUrl: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);

  const target = link?.url ? link : null;
  const targetUrl = target?.url ?? "";
  const backupUrl = target?.backupUrl;
  // 按密钥文本缓存：每次渲染都解析出新的字节数组的话，副作用会把它当成「变了」而反复取流
  const keyHex = target?.key;
  const key = useMemo(() => (keyHex ? keyFromHex(keyHex) : null), [keyHex]);
  const decrypting = Boolean(target?.encrypted);
  // 解密结果只对它对应的那条直链有效
  const ready = decrypting && blob?.forUrl === targetUrl ? blob : null;
  const src = !target ? "" : target.encrypted ? (ready?.url ?? "") : target.url;

  const missingKey = Boolean(target?.encrypted && started && !key);
  const failed = target && failure?.forUrl === targetUrl && !ready ? failure.message : "";
  const error = missingKey ? "这一集是加密流，但取链没有带回能用的密钥，无法在本机解密" : failed;
  const busy = Boolean(target?.encrypted && started && key && !error && !ready);

  // fetchEncryptedMedia 的总进度中，前 90% 是下载，后 10% 是本机处理。
  const ratio = busy && progress?.forUrl === targetUrl ? progress.ratio : null;
  const decryptPhase = ratio !== null && ratio >= 0.9;

  useEffect(() => {
    if (!target?.encrypted || !key || !started || ready) return;
    const url = target.url;
    // 全部动作放进 0ms 定时回调（避免 effect 内同步 setState 的级联渲染）；
    // cleanup 取消定时器时预解密槽**尚未被消费**——所有权未移交、Blob URL 仍归槽位所有，
    // StrictMode 开发态双挂载 / 快速切集 / 卸载都不会悬空或泄漏（0003 审查 P1-5）
    let abortTask: (() => void) | null = null;
    let cancelled = false;
    const t = setTimeout(() => {
      // 1) 优先命中已落槽的下一集预解密缓存：Blob URL 所有权随结果移交本 hook
      const pre = takePredecrypted(url);
      if (pre) {
        setBlob({ forUrl: pre.forUrl, url: pre.blobUrl, file: pre.file });
        return;
      }
      // 2) 若后台预解密正在进行中（尚未落槽），直接接管其在途 Promise，避免同一集并发下载解密两遍
      const inflight = takePredecryptInflight(url);
      if (inflight) {
        abortTask = inflight.abort;
        inflight.promise
          .then((file) => {
            if (cancelled) return;
            setBlob({ forUrl: url, url: URL.createObjectURL(file), file });
          })
          .catch((cause: unknown) => {
            if (cancelled) return;
            setProgress(null);
            setFailure({ forUrl: url, message: describeMediaError(cause) });
          });
        return;
      }
      // 3) 常规路径：发起取流与解密
      const controller = new AbortController();
      abortTask = () => controller.abort();
      fetchEncryptedMedia(url, key, {
        signal: controller.signal,
        backupUrl,
        onProgress: (ratio) => {
          if (!cancelled) setProgress({ forUrl: url, ratio });
        },
      })
        .then((file) => {
          if (cancelled || controller.signal.aborted) return;
          setBlob({ forUrl: url, url: URL.createObjectURL(file), file });
        })
        .catch((cause: unknown) => {
          if (cancelled || controller.signal.aborted) return;
          setProgress(null);
          setFailure({ forUrl: url, message: describeMediaError(cause) });
        });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
      abortTask?.();
    };
  }, [target, targetUrl, backupUrl, key, started, ready, attempt]);

  // 解密结果的地址被新的一份替换时、离开页面时释放（严格模式下挂载时的那次「假卸载」发生在拿到地址之前，不受影响）
  useEffect(
    () => () => {
      if (blob) URL.revokeObjectURL(blob.url);
    },
    [blob],
  );

  return {
    src,
    file: ready?.file ?? null,
    progress: busy ? Math.round((ratio ?? 0) * 100) : null,
    phase: !busy ? null : decryptPhase ? "decrypt" : "download",
    phasePercent: ratio === null ? null : Math.round(decryptPhase ? (ratio - 0.9) * 1000 : (ratio / 0.9) * 100),
    error,
    retry: () => setAttempt((n) => n + 1),
  };
}
