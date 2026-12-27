import { PosterImg } from "@/components/poster-img";

/** 首帧前展示完整封面，播放后仅保留两侧的模糊背景。 */
export function StagePoster({
  cover,
  loading,
  showCover = true,
}: {
  cover?: string;
  loading: boolean;
  showCover?: boolean;
}) {
  return (
    <>
      {cover && (
        <div className="blur" aria-hidden>
          <PosterImg src={cover} alt="" />
        </div>
      )}
      {showCover && (
        <div className="frame" aria-hidden>
          {cover && <PosterImg src={cover} alt="" priority />}
          {(loading || cover) && <div className="skel" />}
        </div>
      )}
    </>
  );
}
