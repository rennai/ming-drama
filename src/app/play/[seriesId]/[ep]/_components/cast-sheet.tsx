"use client";

import { memo, useEffect, useRef, useState } from "react";
import { Ic } from "@/components/icons";
import type { PlayLinkResponse } from "@/lib/play-link";
import type { CastConnectionState, CastSupport, CastTarget } from "@/lib/media/cast";
import type { TvCommandPayload, TvDeviceSummary, TvPlaybackStatus } from "@/lib/tv-cast";
import { fmtClock } from "./use-play-clock";

interface CastSheetProps {
  open: boolean;
  onClose: () => void;
  seriesId: string;
  source: string;
  title: string;
  cover: string;
  ep: number;
  link: PlayLinkResponse | null;
  useSoft: boolean;
  isLockedEp: boolean;
  castSupport: CastSupport;
  castState: CastConnectionState;
  castTarget: CastTarget;
  castNotice: string;
  onTriggerCast: () => void;
  onCopyUrl: (url: string) => Promise<boolean>;
  tvDevices: TvDeviceSummary[];
  tvLoading: boolean;
  activeTvDevice: TvDeviceSummary | null;
  activeTvStatus: TvPlaybackStatus | null;
  onRefreshTv: () => void;
  onCastToTv: (deviceId: string) => void;
  onTvCommand: (cmd: TvCommandPayload) => void;
  onStopTvCast: () => void;
  speedOptions: string[];
  qualityOptions: readonly string[];
}

const stopProp = (e: React.SyntheticEvent) => e.stopPropagation();

function CastSheetImpl({
  open,
  onClose,
  seriesId,
  source,
  title,
  cover,
  ep,
  link,
  useSoft,
  isLockedEp,
  castSupport,
  castState,
  castTarget,
  castNotice,
  onTriggerCast,
  onCopyUrl,
  tvDevices,
  tvLoading,
  activeTvDevice,
  activeTvStatus,
  onRefreshTv,
  onCastToTv,
  onTvCommand,
  onStopTvCast,
  speedOptions,
  qualityOptions,
}: CastSheetProps) {
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedTvLink, setCopiedTvLink] = useState(false);
  const [dragSeek, setDragSeek] = useState<number | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tvLinkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (tvLinkTimerRef.current) clearTimeout(tvLinkTimerRef.current);
    },
    [],
  );

  const hasNativeCast = castSupport.airplay || castSupport.remotePlayback;
  const mediaUrl =
    castTarget.kind === "direct" || castTarget.kind === "plaintext-fallback" ? castTarget.url : "";

  const streamBadge = isLockedEp
    ? "未更新/不可播"
    : !link
      ? "正在取链"
      : castTarget.kind === "direct"
        ? `${castTarget.quality} · 明文直链`
        : castTarget.kind === "plaintext-fallback"
          ? useSoft || castTarget.reason === "soft"
            ? `${link.quality} · 软解播放`
            : `${link.quality} · 加密流`
          : castTarget.kind === "encrypted-only"
            ? `${link.quality} · 纯加密流`
            : "暂无可用片源";

  const handleCopy = async () => {
    if (!mediaUrl) return;
    const ok = await onCopyUrl(mediaUrl);
    if (!ok) return;
    setCopiedUrl(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedUrl(false), 2000);
  };

  const tvReceiverUrl =
    typeof window !== "undefined" ? `${window.location.origin}/tv` : "/tv";

  const handleCopyTvLink = async () => {
    const ok = await onCopyUrl(tvReceiverUrl);
    if (!ok) return;
    setCopiedTvLink(true);
    if (tvLinkTimerRef.current) clearTimeout(tvLinkTimerRef.current);
    tvLinkTimerRef.current = setTimeout(() => setCopiedTvLink(false), 2000);
  };

  // 电视遥控状态派生
  const tvEp = activeTvStatus?.ep ?? ep;
  const tvTotalEps = activeTvStatus?.totalEps ?? 0;
  const tvDur = activeTvStatus?.durationSec ?? 0;
  const tvPos = dragSeek ?? (activeTvStatus?.positionSec ?? 0);
  const tvPlaying = Boolean(activeTvStatus?.playing);
  const tvSpeed = activeTvStatus?.speed || "1.0×";
  const tvQuality = activeTvStatus?.quality || "auto";
  const tvMuted = Boolean(activeTvStatus?.muted);
  const tvVol = activeTvStatus?.volume ?? 1;
  const tvSid = activeTvStatus?.seriesId || seriesId;
  const tvSrc = activeTvStatus?.source || source || "hongguo";

  const tvStateLabel =
    activeTvStatus?.state === "loading"
      ? "加载中"
      : activeTvStatus?.state === "error"
        ? "播放出错"
        : tvPlaying
          ? "播放中"
          : "已暂停";

  const commitTvSeek = (sec: number) => {
    setDragSeek(null);
    onTvCommand({ type: "seek", positionSec: sec });
  };

  const cycleTvSpeed = () => {
    const idx = speedOptions.indexOf(tvSpeed);
    const next = speedOptions[(idx + 1) % speedOptions.length]!;
    onTvCommand({ type: "speed", speed: next });
  };

  const cycleTvQuality = () => {
    const idx = qualityOptions.indexOf(tvQuality);
    const next = qualityOptions[(idx + 1) % qualityOptions.length]!;
    onTvCommand({ type: "quality", quality: next });
  };

  return (
    <>
      <aside
        className={"pvsheet" + (open ? " open" : "")}
        role="dialog"
        aria-modal="true"
        aria-label="投屏到电视"
        aria-hidden={!open}
        onPointerDown={stopProp}
        onPointerUp={stopProp}
        onClick={stopProp}
      >
        <div className="pvsheet-hd">
          <b>投屏到电视</b>
          <button type="button" className="pvsheet-close" onClick={onClose} aria-label="关闭投屏">
            <Ic n="x" s={16} />
          </button>
        </div>
        <div className="pvsheet-bd">
          {activeTvDevice ? (
            /* 已投屏：云端电视遥控面板 */
            <div className="pvtv-remote" data-testid="tv-remote-panel">
              <div className="pvtv-remote-hd">
                <div className="pvtv-remote-name">
                  <Ic n="cast" s={16} />
                  <span>正在「{activeTvDevice.name}」播放</span>
                  <span className="pvtv-lock-badge">可锁屏</span>
                </div>
                <span className="pvtv-state-tag">{tvStateLabel}</span>
              </div>

              <div className="pvtv-remote-info">
                <b>{activeTvStatus?.title || title || "当前剧集"}</b>
                <span>
                  第 {tvEp} 集{tvTotalEps > 0 ? ` / 共 ${tvTotalEps} 集` : ""}
                </span>
              </div>

              {activeTvStatus?.state === "error" && activeTvStatus.errorMsg && (
                <div className="pvcast-notice">{activeTvStatus.errorMsg}</div>
              )}

              {activeTvStatus?.autoplayMuted && (
                <div className="pvcast-notice">
                  电视浏览器限制了自动有声播放（当前静音），请按电视遥控器「确定」键或点击电视画面开启声音。
                </div>
              )}

              <div className="pvtv-seek">
                <input
                  type="range"
                  className="pvtv-range"
                  aria-label="电视播放进度"
                  min={0}
                  max={Math.max(1, tvDur)}
                  value={Math.min(Math.max(0, tvPos), Math.max(1, tvDur))}
                  onChange={(e) => setDragSeek(Number(e.target.value))}
                  onPointerUp={(e) => commitTvSeek(Number((e.currentTarget as HTMLInputElement).value))}
                  onTouchEnd={(e) => commitTvSeek(Number((e.currentTarget as HTMLInputElement).value))}
                  onMouseUp={(e) => commitTvSeek(Number((e.currentTarget as HTMLInputElement).value))}
                />
                <div className="pvtv-time">
                  <span>{fmtClock(tvPos)}</span>
                  <span>{tvDur > 0 ? fmtClock(tvDur) : "--:--"}</span>
                </div>
              </div>

              <div className="pvtv-ctrls">
                <button
                  type="button"
                  className="pvtv-ctrl"
                  disabled={tvEp <= 1}
                  onClick={() =>
                    onTvCommand({
                      type: "load",
                      seriesId: tvSid,
                      source: tvSrc,
                      ep: tvEp - 1,
                      positionSec: 0,
                      quality: tvQuality,
                      speed: tvSpeed,
                      title: activeTvStatus?.title || title,
                      cover: activeTvStatus?.cover || cover,
                    })
                  }
                >
                  <Ic n="skip-back" s={16} />
                  <span>上一集</span>
                </button>
                <button
                  type="button"
                  className="pvtv-ctrl pri"
                  onClick={() => onTvCommand({ type: tvPlaying ? "pause" : "play" })}
                >
                  <Ic n={tvPlaying ? "pause" : "play"} s={18} fill="currentColor" />
                  <span>{tvPlaying ? "暂停" : "播放"}</span>
                </button>
                <button
                  type="button"
                  className="pvtv-ctrl"
                  disabled={tvTotalEps > 0 && tvEp >= tvTotalEps}
                  onClick={() =>
                    onTvCommand({
                      type: "load",
                      seriesId: tvSid,
                      source: tvSrc,
                      ep: tvEp + 1,
                      positionSec: 0,
                      quality: tvQuality,
                      speed: tvSpeed,
                      title: activeTvStatus?.title || title,
                      cover: activeTvStatus?.cover || cover,
                    })
                  }
                >
                  <Ic n="skip-forward" s={16} />
                  <span>下一集</span>
                </button>
              </div>

              <div className="pvtv-subctrls">
                <button type="button" className="pvtv-subbtn" onClick={cycleTvSpeed}>
                  倍速 {tvSpeed}
                </button>
                <button type="button" className="pvtv-subbtn" onClick={cycleTvQuality}>
                  画质 {tvQuality === "auto" ? "自动" : tvQuality}
                </button>
                <button
                  type="button"
                  className="pvtv-subbtn"
                  onClick={() =>
                    onTvCommand({
                      type: "volume",
                      volume: tvMuted ? tvVol || 1 : tvVol,
                      muted: !tvMuted,
                    })
                  }
                >
                  <Ic n={tvMuted ? "volume-x" : "volume-2"} s={14} />
                  <span>{tvMuted ? "取消静音" : "静音"}</span>
                </button>
              </div>

              <button type="button" className="pvtv-stop" onClick={onStopTvCast}>
                结束投屏并回到手机
              </button>
            </div>
          ) : (
            /* 未投屏：在线电视接收端列表 */
            <div className="pvsheet-sec">
              <div className="pvtv-hd">
                <div className="pvsheet-lab">电视接收端投屏（支持锁屏与自动连播）</div>
                <button
                  type="button"
                  className="pvtv-refresh"
                  onClick={onRefreshTv}
                  disabled={tvLoading}
                >
                  {tvLoading ? "刷新中…" : "刷新"}
                </button>
              </div>

              {tvDevices.length > 0 ? (
                <div className="pvtv-list" data-testid="tv-device-list">
                  {tvDevices.map((dev) => (
                    <div key={dev.deviceId} className="pvtv-item">
                      <div className="pvtv-item-meta">
                        <div className="pvtv-item-title">
                          <b>{dev.name}</b>
                          <span className="pvtv-code">#{dev.code}</span>
                        </div>
                        <span className="pvtv-item-sub">
                          {dev.status
                            ? `正在播：${dev.status.title || "剧集"} 第 ${dev.status.ep} 集`
                            : "在线待命 · 加密流也可高清播放"}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="pvtv-castbtn"
                        disabled={isLockedEp}
                        onClick={() => onCastToTv(dev.deviceId)}
                      >
                        投屏
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="pvtv-empty">
                  <b>暂无在线电视接收端</b>
                  <span>
                    在电视浏览器打开下方网址并登录同一账号，即可直接出现在这里，投出后手机可锁屏、切走或刷其他剧。
                  </span>
                  <div className="pvtv-empty-row">
                    <code>{tvReceiverUrl}</code>
                    <button type="button" className="pvcast-subbtn" onClick={handleCopyTvLink}>
                      {copiedTvLink ? "已复制" : "复制网址"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="pvtv-divider">其他投屏方式（无需电视开网页）</div>

          <div className="pvcast-meta">
            <span className="pvcast-meta-name">
              {title || "当前剧集"} · 第 {ep} 集
            </span>
            <span className="pvcast-meta-tag">{streamBadge}</span>
          </div>

          <div className="pvsheet-sec">
            <div className="pvsheet-lab">无线投屏（AirPlay / Cast）</div>
            {isLockedEp || castTarget.kind === "none" ? (
              <div className="pvcast-tip">当前集暂未获取到可投屏片源，请先等待取链完成或切换其他剧集。</div>
            ) : castTarget.kind === "encrypted-only" ? (
              <div className="pvcast-tip">
                本集仅提供加密流，普通浏览器无线投屏无法让电视解密；推荐使用上方「电视接收端 /tv」或下方「系统屏幕镜像」。
              </div>
            ) : (
              <>
                {castState === "connected" ? (
                  <div className="pvcast-connected">
                    <span className="pvcast-connected-info">
                      <Ic n="cast" s={16} /> 正在无线投屏到电视
                    </span>
                    {hasNativeCast && (
                      <button type="button" className="pvcast-subbtn" onClick={onTriggerCast}>
                        切换 / 断开设备
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    {castTarget.kind === "plaintext-fallback" && (
                      <div className="pvcast-tip">
                        {castTarget.reason === "encrypted"
                          ? `当前播放的是加密流，已找到 ${castTarget.variant.quality} 明文直链用于无线投屏。`
                          : `当前走页面软解播放，可切换为 ${castTarget.variant.quality} 明文直链交给电视解码。`}
                      </div>
                    )}
                    {hasNativeCast ? (
                      <button type="button" className="pvcast-pri" onClick={onTriggerCast}>
                        <Ic n="cast" s={17} />
                        <span>
                          {castTarget.kind === "plaintext-fallback"
                            ? `切换 ${castTarget.variant.quality} 明文流并投屏`
                            : castSupport.airplay
                              ? "AirPlay 投屏到电视"
                              : "搜索电视 / 无线投屏"}
                        </span>
                      </button>
                    ) : (
                      <div className="pvcast-tip">
                        当前手机浏览器不支持网页直连无线投屏，推荐使用上方「电视接收端 /tv」或下方直链/屏幕镜像。
                      </div>
                    )}
                  </>
                )}
                {castNotice && <div className="pvcast-notice">{castNotice}</div>}
              </>
            )}
          </div>

          {mediaUrl && (
            <div className="pvsheet-sec">
              <div className="pvsheet-lab">局域网 / DLNA 投屏</div>
              <div className="pvcast-row">
                <button type="button" className="pvcast-secbtn" onClick={handleCopy}>
                  <Ic n={copiedUrl ? "check" : "copy"} s={15} />
                  <span>{copiedUrl ? "已复制直链" : "复制本集直链"}</span>
                </button>
                <a
                  className="pvcast-secbtn"
                  href={mediaUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  <Ic n="external-link" s={15} />
                  <span>外部播放器打开</span>
                </a>
              </div>
              <div className="pvcast-hint">
                复制直链后，可粘贴到乐播投屏、当贝投屏、Web Video Caster 等支持 DLNA 的 App 投送至电视。
              </div>
            </div>
          )}

          <div className="pvsheet-sec">
            <div className="pvsheet-lab">系统屏幕镜像</div>
            <div className="pvcast-guide">
              <div>
                <Ic n="smartphone" s={14} />
                <span>
                  <b>iPhone / iPad：</b>下拉打开控制中心 → 点击「屏幕镜像」→ 选择电视
                </span>
              </div>
              <div>
                <Ic n="smartphone" s={14} />
                <span>
                  <b>Android 手机：</b>下拉快捷栏 → 开启「投屏 / 无线投屏」→ 选择电视
                </span>
              </div>
            </div>
          </div>
        </div>
      </aside>
      {open && (
        <div
          className="sheetbk"
          onPointerDown={stopProp}
          onPointerUp={stopProp}
          onClick={onClose}
        />
      )}
    </>
  );
}

export const CastSheet = memo(CastSheetImpl);
