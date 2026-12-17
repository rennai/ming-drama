import { beforeEach, describe, expect, it, vi } from "vitest";

// 拦掉官网请求：按地址返回详情页（行为规格 docs/source-spec.md §8）
const { webGet } = vi.hoisted(() => ({ webGet: vi.fn() }));
vi.mock("@/lib/source/hongguo/web-base", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  webGet: (url: string) => webGet(url),
}));

import { fetchPublicDetails } from "@/lib/source/hongguo/series";

/**
 * 详情页的公开数据：评分、评分人数、点赞数、首次公开日期。
 * 页面数据里先是不含业务字段的布局条目，要按内容特征认出业务条目；
 * 认条目看的是互动数据（评分/点赞），没有互动数据时才退到带剧集信息的条目。
 */

const STAMP = Date.UTC(2026, 10, 22) / 1000;
const DAY = new Date(STAMP * 1000).toISOString().slice(0, 10);

/** 官网详情页：loaderData 里一个空的布局条目 + 给定的业务条目 */
const detailPage = (entry: Record<string, unknown>) =>
  `<script>window._ROUTER_DATA = ${JSON.stringify({ loaderData: { "root-layout": {}, "detail_(x)/page": entry } })};</script>`;

/** 回某一剧号的详情页 */
const serveDetail = (sid: string, entry: Record<string, unknown>) =>
  webGet.mockImplementation((url: string) =>
    Promise.resolve(new URL(url).searchParams.get("series_id") === sid ? detailPage(entry) : ""),
  );

describe("详情页公开数据", () => {
  beforeEach(() => {
    webGet.mockReset();
  });

  it("业务条目只带评分和点赞时也认得出：评分、评分人数、点赞、首次公开日期照常取到", async () => {
    serveDetail("77000041", {
      seriesSocialInfo: { rating: "8.6", rating_count: "32000", series_like_count: "12000" },
      seriesDetail: { series_id: "77000041", first_visible_time: STAMP },
    });
    expect(await fetchPublicDetails("77000041")).toEqual({
      score: 8.6,
      scoreCount: "32000",
      likes: "12000",
      firstPublicDate: DAY,
    });
  });

  it("互动数据与剧集信息分在两个条目里时，取带互动数据的那个（哪怕它排在后面）", async () => {
    webGet.mockImplementation(() =>
      Promise.resolve(
        `<script>window._ROUTER_DATA = ${JSON.stringify({
          loaderData: {
            "first/page": { seriesDetail: { series_id: "77000042", first_visible_time: 1 } },
            "second/page": {
              seriesSocialInfo: { rating: "9.1", rating_count: "7", series_like_count: "42" },
              seriesDetail: { series_id: "77000042", first_visible_time: STAMP },
            },
          },
        })};</script>`,
      ),
    );
    const data = await fetchPublicDetails("77000042");
    expect(data.score).toBe(9.1);
    expect(data.firstPublicDate).toBe(DAY);
  });

  it("业务条目没有互动数据时退到带剧集信息的条目：评分为空，首次公开日期仍取到", async () => {
    serveDetail("77000043", {
      seriesDetail: { series_id: "77000043", first_visible_time: STAMP },
    });
    expect(await fetchPublicDetails("77000043")).toEqual({
      score: null,
      scoreCount: "",
      likes: "",
      firstPublicDate: DAY,
    });
  });

  it("页面数据里没有业务条目时抛错，由调用方兜底", async () => {
    webGet.mockImplementation(() => Promise.resolve("<html><body>风控空页</body></html>"));
    await expect(fetchPublicDetails("77000044")).rejects.toThrow("DETAIL_SCHEMA");
  });

  it("页面包含 __ac_nonce / TTGCaptcha 风控特征时抛出 WEB_RISK_CONTROL", async () => {
    webGet.mockImplementation(() =>
      Promise.resolve("<html><script>var __ac_nonce='x';TTGCaptcha.init({});</script></html>"),
    );
    await expect(fetchPublicDetails("77000045")).rejects.toThrow("WEB_RISK_CONTROL");
  });
});
