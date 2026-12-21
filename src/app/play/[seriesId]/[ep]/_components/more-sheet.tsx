"use client";

import { memo } from "react";
import { Ic } from "@/components/icons";
import type { CastConnectionState } from "@/lib/media/cast";

interface MoreSheetProps {
  open: boolean;
  onClose: () => void;
  speed: string;
  speedOptions: string[];
  onSelectSpeed: (speed: string) => void;
  quality: string;
  qualityOptions: readonly string[];
  onSelectQuality: (quality: string) => void;
  landscape: boolean;
  onSetLandscape: (next: boolean) => void;
  fav: boolean;
  onToggleFav: () => void;
  downloading: boolean;
  isLockedEp: boolean;
  onDownload: () => void;
  onOpenDetail: () => void;
  castState: CastConnectionState;
  onOpenCast: () => void;
}

const stopProp = (e: React.SyntheticEvent) => e.stopPropagation();

function MoreSheetImpl({
  open,
  onClose,
  speed,
  speedOptions,
  onSelectSpeed,
  quality,
  qualityOptions,
  onSelectQuality,
  landscape,
  onSetLandscape,
  fav,
  onToggleFav,
  downloading,
  isLockedEp,
  onDownload,
  onOpenDetail,
  castState,
  onOpenCast,
}: MoreSheetProps) {
  return (
    <>
      <aside
        className={"pvsheet" + (open ? " open" : "")}
        role="dialog"
        aria-modal="true"
        aria-label="更多"
        aria-hidden={!open}
        onPointerDown={stopProp}
        onPointerUp={stopProp}
        onClick={stopProp}
      >
        <div className="pvsheet-hd">
          <b>更多</b>
          <button type="button" className="pvsheet-close" onClick={onClose} aria-label="关闭更多">
            <Ic n="x" s={16} />
          </button>
        </div>
        <div className="pvsheet-bd">
          <button
            type="button"
            className="pvsheet-cast-row"
            onClick={() => {
              onClose();
              onOpenCast();
            }}
          >
            <span className="pvsheet-cast-ico">
              <Ic n="cast" s={18} />
            </span>
            <span className="pvsheet-cast-text">
              <b>投屏到电视</b>
              <span>{castState === "connected" ? "正在无线投屏中 · 点击管理" : "支持 AirPlay / 无线投屏 / DLNA 直链"}</span>
            </span>
            {castState === "connected" && <span className="pvsheet-badge">投屏中</span>}
            <Ic n="chevron-right" s={16} />
          </button>

          <div className="pvsheet-sec">
            <div className="pvsheet-lab">播放倍速</div>
            <div className="pvsheet-chips">
              {speedOptions.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  className={"pvsheet-chip" + (speed === opt ? " on" : "")}
                  onClick={() => onSelectSpeed(opt)}
                >
                  {opt}
                </button>
              ))}
            </div>
          </div>

          <div className="pvsheet-sec">
            <div className="pvsheet-lab">画质清晰度</div>
            <div className="pvsheet-chips">
              {qualityOptions.map((q) => (
                <button
                  key={q}
                  type="button"
                  className={"pvsheet-chip" + (quality === q ? " on" : "")}
                  onClick={() => onSelectQuality(q)}
                >
                  {q === "auto" ? "自动" : q}
                </button>
              ))}
            </div>
          </div>

          <div className="pvsheet-sec">
            <div className="pvsheet-lab">画面方向</div>
            <div className="pvsheet-chips">
              <button
                type="button"
                className={"pvsheet-chip" + (!landscape ? " on" : "")}
                onClick={() => onSetLandscape(false)}
              >
                竖屏播放
              </button>
              <button
                type="button"
                className={"pvsheet-chip" + (landscape ? " on" : "")}
                onClick={() => onSetLandscape(true)}
              >
                横屏 90°
              </button>
            </div>
          </div>

          <div className="pvsheet-acts">
            <button
              type="button"
              className={"pvsheet-act" + (fav ? " hot" : "")}
              onClick={onToggleFav}
            >
              <Ic n="heart" s={16} fill={fav ? "currentColor" : "none"} />
              <span>{fav ? "已收藏" : "收藏"}</span>
            </button>
            <button
              type="button"
              className="pvsheet-act"
              onClick={onDownload}
              disabled={downloading || isLockedEp}
            >
              <Ic n="download" s={16} />
              <span>{downloading ? "取链中…" : "下载本集"}</span>
            </button>
            <button
              type="button"
              className="pvsheet-act"
              onClick={() => {
                onClose();
                onOpenDetail();
              }}
            >
              <Ic n="list" s={16} />
              <span>剧集详情</span>
            </button>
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

export const MoreSheet = memo(MoreSheetImpl);
