"use client";

import { memo, useEffect, type RefObject } from "react";
import { Ic } from "@/components/icons";
import type { EpisodeDetail, SeriesDetail } from "@/lib/source/types";

/**
 * 播放页选集与信息侧栏（0002 计划 §2.1 / §2.2）：
 *  - React.memo 隔离：仅在 detail/cur/fav/downloading/锁定态/开关状态等低频输入变化时重渲染，
 *    播放期间（timeupdate 高频更新走时钟 store）保持 0 次重渲染；
 *  - 内层 .epanel-inner 定宽容器：宽屏折叠时外层 overflow hidden 裁剪、内层保持 308px 完整排布，
 *    彻底消灭宽度过渡期间文字折行与网格挤压（窄屏内层 width:100%，视觉不变）。
 */

interface EpisodePanelProps {
  detail: SeriesDetail | null;
  detailLoading: boolean;
  cur: number;
  total: number;
  updatedEps: number;
  fav: boolean;
  downloading: boolean;
  isLockedEp: boolean;
  sheet: boolean;
  panelOpen: boolean;
  ranges: { start: number; end: number }[];
  rangeIdx: number;
  visibleEpisodes: EpisodeDetail[];
  epGridRef: RefObject<HTMLDivElement | null>;
  curEpBtnRef: RefObject<HTMLButtonElement | null>;
  epKey: string;
  isNarrow: () => boolean;
  jump: (n: number | null) => void;
  setSheet: (v: boolean) => void;
  setRangeOverride: (v: { epKey: string; idx: number }) => void;
  toggleFav: () => void;
  downloadCurrentEp: () => void;
  openDetail: () => void;
}

function EpisodePanelImpl({
  detail,
  detailLoading,
  cur,
  total,
  updatedEps,
  fav,
  downloading,
  isLockedEp,
  sheet,
  panelOpen,
  ranges,
  rangeIdx,
  visibleEpisodes,
  epGridRef,
  curEpBtnRef,
  epKey,
  isNarrow,
  jump,
  setSheet,
  setRangeOverride,
  toggleFav,
  downloadCurrentEp,
  openDetail,
}: EpisodePanelProps) {
  // 选集网格内部滚动定位到当前集（仅操作网格自身 scrollTop，不触碰祖先容器）
  useEffect(() => {
    const visible = isNarrow() ? sheet : panelOpen;
    if (!visible) return;
    const grid = epGridRef.current;
    const btn = curEpBtnRef.current;
    if (!grid || !btn) return;
    const target = btn.offsetTop - grid.clientHeight / 2 + btn.clientHeight / 2;
    grid.scrollTop = Math.max(0, target);
  }, [cur, sheet, panelOpen, rangeIdx, isNarrow, epGridRef, curEpBtnRef, visibleEpisodes]);

  const serial = detail?.summary.status === "serial";
  const episodeCount = serial
    ? `更新至 ${updatedEps} / ${total} 集`
    : `全 ${total} 集${detail?.summary.statusUnknown ? "" : " · 完结"}`;

  return (
    <>
      {/* 选集与剧集信息面板：窄屏=底部抽屉，宽屏=右侧可折叠沉浸侧栏 */}
      <aside className={"epanel" + (sheet ? " open" : "") + (!panelOpen ? " collapsed" : "")}>
        <div className="epanel-inner">
          <div className="pinfo">
            <h4 title={detail?.summary.title}>
              {detailLoading ? <span className="skel play-title-skel" aria-hidden /> : detail?.summary.title || "剧集详情"}
            </h4>
            <div className="m">
              {detailLoading && <span className="skel play-desc-skel" aria-hidden />}
              {detail?.summary.tags.length ? <span>{detail.summary.tags.join(" · ")}</span> : null}
              {total > 0 && <span>{episodeCount}</span>}
              {detail?.publicData.score !== null && detail && (
                <span className="hp">
                  <Ic n="star" s={11} fill="currentColor" /> {detail.publicData.score}
                </span>
              )}
            </div>
            <div className="pacts">
              <button className={fav ? "love" : ""} onClick={toggleFav}>
                <Ic n="heart" s={13} fill={fav ? "currentColor" : "none"} /> {fav ? "已收藏" : "收藏"}
              </button>
              <button onClick={downloadCurrentEp} disabled={downloading || isLockedEp}>
                <Ic n="download" s={13} /> {downloading ? "取链中…" : "下载本集"}
              </button>
              <button onClick={openDetail}>
                详情 <Ic n="chevron-right" s={12} />
              </button>
            </div>
          </div>
          <div className="etabs">
            <button className="on">选集</button>
            <button className="shclose" onClick={() => setSheet(false)}>
              收起
            </button>
          </div>
          <div className="esub">
            {total > 0 && `共 ${total} 集 · `}{serial && `已更新 ${updatedEps} 集 · `}正在看第 {cur} 集
          </div>
          {ranges.length > 1 && (
            <div className="eranges">
              {ranges.map((r, i) => (
                <button
                  key={r.start}
                  className={"erng" + (i === rangeIdx ? " on" : "")}
                  onClick={() => setRangeOverride({ epKey, idx: i })}
                >
                  {r.start}-{r.end}
                </button>
              ))}
            </div>
          )}
          <div className="egrid" ref={epGridRef}>
            {detailLoading && Array.from({ length: 15 }, (_, i) => (
              <span key={i} className="skel" style={{ height: "var(--eg-h)" }} aria-hidden />
            ))}
            {visibleEpisodes.map((e) => (
              <button
                key={e.ep}
                ref={e.ep === cur ? curEpBtnRef : undefined}
                className={"eg" + (e.ep === cur ? " cur" : e.ep < cur ? " wd" : "") + (e.locked ? " lk" : "")}
                onClick={() => {
                  if (e.locked) return;
                  jump(e.ep);
                }}
              >
                {e.ep}
              </button>
            ))}
          </div>
        </div>
      </aside>
      {sheet && (
        <div
          className="sheetbk"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setSheet(false)}
        />
      )}
    </>
  );
}

export const EpisodePanel = memo(EpisodePanelImpl);
