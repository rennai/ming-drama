/**
 * MingDrama 品牌图形标识（MD Monogram · 明剧合印）。
 * 几何母版归档于 docs/brand/logo/symbol/ming-drama-symbol-amber.svg（紧裁切 viewBox 20 48 216 160）。
 */
const MD_PATH =
  "M28.0 208.0 A8.0 8.0 0 0 1 20.0 200.0 L20.0 58.0 A10.0 10.0 0 0 1 30.0 48.0 L49.1 48.0 A5.0 5.0 0 0 1 53.4 50.5 L80.1 96.7 A4.5 4.5 0 0 0 87.9 96.7 L114.6 50.5 A5.0 5.0 0 0 1 118.9 48.0 L156.0 48.0 A80.0 80.0 0 0 1 156.0 208.0 L124.0 208.0 A8.0 8.0 0 0 1 116.0 200.0 L116.0 119.1 A3.5 3.5 0 0 0 109.5 117.3 L88.3 153.9 A5.0 5.0 0 0 1 79.7 153.9 L58.5 117.3 A3.5 3.5 0 0 0 52.0 119.1 L52.0 200.0 A8.0 8.0 0 0 1 44.0 208.0 Z  M148.0 104.3 A6.5 6.5 0 0 1 157.8 98.6 L198.9 122.4 A6.5 6.5 0 0 1 198.9 133.6 L157.8 157.4 A6.5 6.5 0 0 1 148.0 151.7 Z";

export function BrandMark({ h = 18 }: { h?: number }) {
  const w = Math.round(h * 1.35 * 10) / 10;
  return (
    <svg
      className="brand-mark"
      viewBox="20 48 216 160"
      width={w}
      height={h}
      aria-hidden="true"
      focusable="false"
    >
      <path fill="currentColor" fillRule="evenodd" d={MD_PATH} />
    </svg>
  );
}
