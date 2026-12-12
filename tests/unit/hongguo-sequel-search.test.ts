import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/media-guard", () => ({ assertPublicHttpUrl: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/source/hongguo/sdk-client", () => ({
  SDK_BATCH: 8,
  getSdkClient: vi.fn(() => null),
}));

import { adapter } from "@/lib/source/hongguo";
import {
  closeSearchSession,
  extractSdkGlueInitArg,
  extractSdkGlueUrl,
  HongguoSearchError,
  searchWeb,
} from "@/lib/source/hongguo/search";
import { extractRelatedDramas } from "@/lib/source/hongguo/series";

function detailHtml(sid: string, title: string, relatedDramas: Record<string, unknown>[]) {
  const router = {
    loaderData: {
      [`detail_page`]: {
        seriesDetail: {
          series_id: sid,
          series_name: title,
          episode_cnt: 66,
          series_episode_info: { episode_cnt: 66, episode_total_cnt: 66, series_status: 0 },
        },
        seriesSocialInfo: { rating: 8.5 },
      },
    },
  };
  const fnArgs = JSON.stringify(["detail_page", "recommendations", { isSuccess: true, relatedDramas }])
    .replaceAll('"', "&quot;");
  return `<html><script>window._ROUTER_DATA=${JSON.stringify(router)};</script><script async data-fn-name="r" data-script-src="modern-run-router-data-fn" data-fn-args='${fnArgs}'></script></html>`;
}

function playerHtml(sid: string, title: string) {
  const router = {
    loaderData: {
      [`player_(${sid})/page`]: {
        seriesDetail: {
          series_id: sid,
          series_name: title,
          vid_list: ["101", "102"],
          series_episode_info: { episode_cnt: 2, episode_total_cnt: 2, series_status: 0 },
        },
      },
    },
  };
  return `<html><script>window._ROUTER_DATA=${JSON.stringify(router)};</script></html>`;
}

describe("hongguo 搜索与详情相关作品解析", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    closeSearchSession();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    closeSearchSession();
    vi.unstubAllGlobals();
  });

  it("extractSdkGlueUrl 与 extractSdkGlueInitArg 正确提取脚本与配置", () => {
    const html = `<script src="//lf-c-flwb.bytetos.com/obj/rc-client-security/web/glue/1.0.0.66/sdk-glue.js"></script>
      <script data-sdk-glue-default="init">window._SdkGlueInit&&window._SdkGlueInit({self:{aid:8662,pageId:48688},bdms:{paths:{include:["^/api/search/result/?$"]},aid:8662}})</script>`;
    expect(extractSdkGlueUrl(html)).toBe(
      "https://lf-c-flwb.bytetos.com/obj/rc-client-security/web/glue/1.0.0.66/sdk-glue.js",
    );
    expect(extractSdkGlueInitArg(html)).toBe(
      '{self:{aid:8662,pageId:48688},bdms:{paths:{include:["^/api/search/result/?$"]},aid:8662}}',
    );
  });

  it("searchWeb 校验非法输入并在无 sdk-glue 时直连解析结果", async () => {
    await expect(searchWeb("   ")).rejects.toMatchObject({ kind: "input" });
    await expect(searchWeb("test", 0)).rejects.toMatchObject({ kind: "input" });

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.endsWith("/search")) return new Response("<html><body>no glue</body></html>", { status: 200 });
      if (u.includes("/api/search/result")) {
        return new Response(
          JSON.stringify({
            searchList: [
              {
                video_data: {
                  series_id: "77000001",
                  series_title: "测试搜剧2",
                  episode_cnt: 66,
                  episode_right_text: "全66集",
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected ${u}`);
    });

    const items = await searchWeb("测试搜剧");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "77000001", title: "测试搜剧2", totalEps: 66 });
  });

  it("searchWeb 遇到 429 与空响应正确归类 HongguoSearchError", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.endsWith("/search")) return new Response("<html></html>", { status: 200 });
      return new Response("", { status: 429 });
    });
    await expect(searchWeb("限流词")).rejects.toBeInstanceOf(HongguoSearchError);
    await expect(searchWeb("限流词_two")).rejects.toMatchObject({ kind: "upstream", message: "搜索过于频繁" });
  });

  it("extractRelatedDramas 从详情流式脚本提取多季并正确解析「共N集」", () => {
    const html = detailHtml("7664210754215611416", "蜜梨传2", [
      {
        series_id: "7630818498452671513",
        series_name: "蜜梨传1",
        series_cover: "https://img.example/1.jpg",
        tags: ["爱情"],
        episode_right_text: "共66集",
      },
      {
        series_id: "7704577081954274328",
        series_name: "蜜梨传3",
        series_cover: "https://img.example/3.jpg",
        tags: ["爱情"],
        episode_right_text: "共71集",
      },
    ]);
    const rel = extractRelatedDramas(html);
    expect(rel).toHaveLength(2);
    expect(rel[1]).toMatchObject({
      id: "7704577081954274328",
      title: "蜜梨传3",
      totalEps: 71,
      statusUnknown: true,
    });
  });

  it("HongguoAdapter.sequel 即使搜索失败也能从详情 relatedDramas 找到第三季并置顶", async () => {
    const sid = "88000002";
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes(`/player/${sid}`)) {
        return new Response(playerHtml(sid, "蜜梨传2"), { status: 200 });
      }
      if (u.includes(`/detail?series_id=${sid}`)) {
        return new Response(
          detailHtml(sid, "蜜梨传2", [
            { series_id: "88000001", series_name: "蜜梨传1", episode_right_text: "共66集" },
            { series_id: "88000003", series_name: "蜜梨传3", episode_right_text: "共71集" },
            { series_id: "88000099", series_name: "无关推荐剧", episode_right_text: "共50集" },
          ]),
          { status: 200 },
        );
      }
      if (u.endsWith("/search") || u.includes("/api/search/result")) {
        return new Response("Access Denied", { status: 444 });
      }
      throw new Error(`unexpected ${u}`);
    });

    const seq = await adapter.sequel(sid);
    expect(seq.map((x) => [x.id, x.title])).toEqual([
      ["88000003", "蜜梨传3"],
      ["88000001", "蜜梨传1"],
    ]);
  });
});
