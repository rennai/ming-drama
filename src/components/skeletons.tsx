/**
 * 全站统一纯 CSS Shimmer 骨架屏（0002 计划 §2.4）：
 *  - 只依赖 globals.css 的 .skel 扫光类，无第三方动画库；
 *  - 组件结构与真实布局同构（复用 .grid/.card/.lrow/.mhero/.detail 等既有类与容器查询形态），
 *    数据到达前后宽度一致，不产生额外 CLS；
 *  - 外层类名与真实内容容器（.grid）区分开，避免命中既有选择器与测试断言；
 *  - 全部 aria-hidden：骨架是纯装饰，屏幕阅读器跳过。
 */
import type { CSSProperties } from "react";

const FILL: CSSProperties = { position: "absolute", inset: 0 };

/** 海报网格骨架：复用 .grid + .card .cv 3/4 比例（首页热播区、找剧首屏、搜索加载中、收藏列表共用） */
export function CardGridSkeleton({ count = 12, style }: { count?: number; style?: CSSProperties }) {
  return (
    <div className="grid-skel" style={style} aria-hidden>
      {Array.from({ length: count }, (_, i) => (
        <div className="card" key={i}>
          <div className="cv skel" />
          <b className="skel" style={{ display: "block", height: "var(--fs-base)", width: "74%", marginTop: 7 }} />
          <span className="skel" style={{ display: "block", height: "var(--fs-xs)", width: "42%", marginTop: 6 }} />
        </div>
      ))}
    </div>
  );
}

/** 宽屏 Hero 焦点位骨架（窄屏 .hero{display:none} 自动隐藏，窄屏不占位） */
export function HeroSkeleton() {
  return (
    <section className="hero skel-hero" aria-hidden>
      <div className="skel" style={FILL} />
    </section>
  );
}

/** 剧集详情骨架：同时包含移动端 .mhero 大图骨架与宽屏 .lft/.rgt 双栏骨架（修复移动端无骨架） */
export function SeriesDetailSkeleton() {
  return (
    <div aria-hidden>
      <div className="mhero">
        <div className="skel" style={FILL} />
      </div>
      <div className="detail">
        <div className="lft">
          <div className="lb">
            <div className="skel" style={{ width: "100%", aspectRatio: "2 / 3", borderRadius: 2 }} />
          </div>
          <div className="skel" style={{ height: 44, marginTop: 12 }} />
          <div className="skel" style={{ height: 38, marginTop: 9 }} />
          <div className="skel" style={{ height: 38, marginTop: 9 }} />
        </div>
        <div className="rgt">
          <div className="skel" style={{ height: 24, width: "55%" }} />
          <div className="skel" style={{ height: 13, width: "72%", marginTop: 10 }} />
          <div className="skel" style={{ height: 13, width: "62%", marginTop: 8 }} />
          <div className="skel" style={{ height: 13, width: "40%", marginTop: 8 }} />
          <div className="epgrid skel-epgrid">
            {Array.from({ length: 20 }, (_, i) => (
              <div key={i} className="skel" style={{ height: "var(--ep-h)" }} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 历史播放/下载记录等列表行骨架：复用 .lrow 的缩略图 + 文本 + 操作区结构 */
export function ListRowsSkeleton({ count = 5 }: { count?: number }) {
  return (
    <div aria-hidden>
      {Array.from({ length: count }, (_, i) => (
        <div className="lrow" key={i}>
          <div className="thumb skel" />
          <div className="li">
            <b className="skel" style={{ display: "block", height: "var(--fs-base)", width: "62%" }} />
            <div className="skel" style={{ height: "var(--fs-xs)", width: "45%", marginTop: 7 }} />
          </div>
          <div className="acts">
            <div className="skel" style={{ height: 32, width: 72, borderRadius: 99 }} />
          </div>
        </div>
      ))}
    </div>
  );
}
