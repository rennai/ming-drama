import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { assertPublicHttpUrlMock } = vi.hoisted(() => ({
  assertPublicHttpUrlMock: vi.fn(async (_url: string) => ({ ok: true })),
}));

// 取链前的公网校验要做域名解析，测试里默认放行（特定用例可覆盖）
vi.mock("@/lib/media-guard", () => ({ assertPublicHttpUrl: assertPublicHttpUrlMock }));

// 可选外部签名服务线路按桩处理（本测只钉取链链路的走向，不测外部实现）
vi.mock("@/lib/source/hongguo/sdk-client", () => ({
  SDK_BATCH: 8,
  getSdkClient: vi.fn(() => null),
}));

import { adapter } from "@/lib/source/hongguo";
import { getSdkClient, type SdkClient, type SdkVideo } from "@/lib/source/hongguo/sdk-client";
import { fetchEpisodeList, fetchSeriesDetail, fetchWebPlayUrl } from "@/lib/source/hongguo/series";

/**
 * 红果分集锁定判定与取链走向（行为规格 docs/source-spec.md §5、§6.1-兜底、§12；decisions #46、#47、#73）。
 * 取链顺序：可选外部签名服务线路（启用时）→ 官网直链 → 官网公开兜底；
 * 网页源只公开前 N 集，之后的集靠外部扩展线路；线路失败只记录不终止。
 * 官网播放页有两种形状：旧形状给完整的纯数字编号表；2026-11-27 起只给公开的前几集（混淆串），
 * 完整的编号表要向外部签名服务要。
 */

const VIDS = ["601", "602", "603", "604", "605", "606", "607", "608"]; // 8 集，网页源公开前 5
/** 新形状：页面只列公开的前 5 集，编号是混淆串；这部剧共 10 集 */
const TOKENS = ["ip5p0TEniojr9AzEFniQNS7xYUI", "Y1gTPrp_QWMWyi3Jsr4r_R41QwU", "LSJJY4PNLcrxPLrUvkb-ftMzsns", "DaIHUoFwsQ3dLJgqHeCeDRNilxY", "x31CBXYHd1rNACMNZPxqaBiBuzY"].map(
  (tail) => `v1_${tail}`,
);
/** 外部签名服务给的完整编号表（纯数字），与 TOKENS 对应的是同一部剧 */
const APP_VIDS = ["7001", "7002", "7003", "7004", "7005", "7006", "7007", "7008", "7009", "7010"];

const SDK_URL = "https://v95-reading-video.qznovelvod.com/sdk/1080.mp4";
const KEY = "ca7de25fdfa1a3f5307f11e2fec9ff9e";
/** 外部签名服务给出的播放模型：两条加密的 HEVC 流（1080p、360p） */
const sdkVideo = (url = SDK_URL, video = VIDS[5]!): SdkVideo => ({
  video,
  model: {
    video_list: [
      {
        main_url: url,
        video_meta: { definition: "1080p", codec_type: "bytevc1", vwidth: 1080, vheight: 1924, size: 6335959 },
        encrypt_info: { encrypt: true, kid: "6af09811", encryption_method: "cenc-aes-ctr" },
      },
      {
        main_url: "https://v95-reading-video.qznovelvod.com/sdk/360.mp4",
        video_meta: { definition: "360p", codec_type: "bytevc1", vwidth: 360, vheight: 642 },
        encrypt_info: { encrypt: true, kid: "6af09811" },
      },
    ],
  },
  contentKeys: [KEY, "0123456789abcdef0123456789abcdef"],
});

/** 可逐项配置的签名库线路替身 */
function fakeSdk(options: { videos?: SdkVideo[]; vids?: string[]; error?: Error; degraded?: boolean } = {}): SdkClient {
  const cache = new Map<string, SdkVideo>();
  return {
    resolveMany: vi.fn(async (videos: readonly string[]) => {
      if (options.error) throw options.error;
      const matched = (options.videos ?? []).filter((v) => videos.includes(v.video));
      for (const item of matched) cache.set(item.video, item);
      return {
        videos: new Map(matched.map((v) => [v.video, v])),
        userAgent: "ua",
      };
    }),
    cached: vi.fn((video: string) => cache.get(video)),
    invalidate: vi.fn((video: string) => {
      cache.delete(video);
    }),
    episodeVids: vi.fn(async () => {
      if (options.error) throw options.error;
      return options.vids ?? [];
    }),
    isDegraded: vi.fn(() => Boolean(options.degraded)),
    describe: vi.fn(() => "SDK_REJECTED: playback-send: SessionError: playback-unavailable"),
  };
}

/** 官网播放页样例的骨架；seo=true 时带上首集的 SEO 地址（ld+json 里的 VideoObject） */
const routerPage = (sid: string, seriesDetail: Record<string, unknown>, page: Record<string, unknown> = {}, seo = false) =>
  new Response(
    `<html><head>${
      seo
        ? `<script type="application/ld+json">${JSON.stringify({
            "@type": "VideoObject",
            contentUrl: `https://hongguoduanju.com/video/public/${TOKENS[0]}/360p.mp4`,
          })}</script>`
        : ""
    }</head><script>window._ROUTER_DATA=${JSON.stringify({
      loaderData: { [`player_(${sid})/page`]: { seriesDetail: { series_id: sid, ...seriesDetail }, ...page } },
    })};</script></html>`,
  );

/** 官网播放页样例（旧形状）：vid_list 8 集、总数 10（后 2 集未更新）、网页源公开前 5 集 */
const playerPage = (sid: string) =>
  routerPage(sid, {
    vid_list: VIDS,
    accessible_episode_cnt: 5,
    series_episode_info: { episode_cnt: VIDS.length, episode_total_cnt: 10, series_status: 0 },
  });

/**
 * 官网播放页样例（新形状）：只列公开的前 5 集（混淆串），总数 10。
 * seo 指明页面带不带首集的 SEO 地址：trial=带、且页面标「受保护播放」（那只是 10 秒试看流）；full=带、没标（整集）。
 */
const tokenPage = (sid: string, seo: "none" | "full" | "trial" = "none") =>
  routerPage(
    sid,
    {
      vid_list: TOKENS,
      accessible_episode_cnt: TOKENS.length,
      series_episode_info: { episode_cnt: 10, episode_total_cnt: 10, series_status: 0 },
      ...seriesOverrides.get(sid),
    },
    seo === "none"
      ? {}
      : { publicVideoSeo: { available: true, seriesId: sid, itemId: TOKENS[0] }, ...(seo === "trial" ? { protectedPlayback: true } : {}) },
    seo !== "none",
  );

let fetchMock: ReturnType<typeof vi.fn>;
/** true=兜底接口按公开集给 200+main_url；false=非公开集 403（默认） */
let publicFallbackOk: boolean;
/** 本用例里签名库线路是否返回模型 */
let sdk: SdkClient | null;
/** 本用例的官网播放页是哪种形状；哪些剧号的页面带首集的 SEO 地址；哪些剧号的剧集信息要改（如连载状态） */
let pageShape: "numeric" | "token";
const seoModes = new Map<string, "full" | "trial">();
const seriesOverrides = new Map<string, Record<string, unknown>>();

beforeEach(() => {
  publicFallbackOk = false;
  sdk = null;
  pageShape = "numeric";
  seoModes.clear();
  seriesOverrides.clear();
  assertPublicHttpUrlMock.mockReset();
  assertPublicHttpUrlMock.mockImplementation(async () => ({ ok: true }));
  vi.mocked(getSdkClient).mockReset();
  vi.mocked(getSdkClient).mockImplementation(() => sdk);
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const u = new URL(String(input));
    if (u.pathname === "/api/video/protected/fallback-play-info") {
      if (publicFallbackOk) {
        return new Response(
          JSON.stringify({
            main_url: "https://v.qznovelvod.com/web/ep.mp4",
            url_expire: Math.floor(Date.now() / 1000) + 3600,
            base_resp: { StatusCode: 0 },
          }),
          { status: 200 },
        );
      }
      // 非公开集：403 + public_fallback_unavailable（实测行为）
      return new Response(JSON.stringify({ error: "public_fallback_unavailable" }), { status: 403 });
    }
    if (u.pathname.startsWith("/player/")) {
      const sid = u.pathname.split("/")[2]!;
      return pageShape === "token" ? tokenPage(sid, seoModes.get(sid)) : playerPage(sid);
    }
    throw new Error(`测试未覆盖的请求：${input}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const webCalls = () => fetchMock.mock.calls.filter((call) => !String(call[0]).includes("/player/")).length;

describe("红果分集锁定判定", () => {
  it("网页源公开前缀之外的集不标锁定；只有 vid_list 缺 vid 的未更新集锁定", async () => {
    const { episodes } = await fetchEpisodeList("77000001");
    expect(episodes).toHaveLength(10);
    expect(episodes.slice(0, 8).map((e) => [e.ep, e.locked])).toEqual(
      VIDS.map((_, i) => [i + 1, false]),
    );
    expect(episodes.slice(8).map((e) => [e.ep, e.locked])).toEqual([
      [9, true],
      [10, true],
    ]);
  });
});

describe("红果取链顺序", () => {
  it("外部签名服务未安装时整条线路停用：直链失败时回落官网公开兜底，成功即返回", async () => {
    publicFallbackOk = true;
    const link = await adapter.playLink("77000002", 1, "auto", "u1");
    expect(link.unplayable).toBeFalsy();
    expect(link.url).toBe("https://v.qznovelvod.com/web/ep.mp4");
    expect(link.codec).toBe("h264");
  });

  it("签名库线路给出带密钥的加密档时直接采用，不再请求官网线路", async () => {
    sdk = fakeSdk({ videos: [sdkVideo()] });
    const link = await adapter.playLink("77000003", 6, "auto", "u1");
    expect(link.unplayable).toBeFalsy();
    expect(link.url).toBe(SDK_URL);
    expect(link.quality).toBe("1080P");
    expect(link.variants).toEqual([
      { quality: "1080P", codec: "hevc", width: 1080, height: 1924, encrypted: true, key: KEY, url: SDK_URL, size: 6335959 },
      { quality: "360P", codec: "hevc", width: 360, height: 642, encrypted: true, key: "0123456789abcdef0123456789abcdef", url: "https://v95-reading-video.qznovelvod.com/sdk/360.mp4" },
    ]);
    expect(sdk!.resolveMany).toHaveBeenCalledWith(["606", "607", "608"]);
    expect(webCalls()).toBe(0);
  });

  it("签名库线路失败时落到官网线路，并记下失败原因", async () => {
    sdk = fakeSdk({ error: new Error("boom") });
    publicFallbackOk = true;
    const link = await adapter.playLink("77000004", 1, "auto", "u1");
    expect(link.url).toBe("https://v.qznovelvod.com/web/ep.mp4");
    expect(link.quality).toBe("360P");
    expect(sdk!.describe).toHaveBeenCalled();
  });

  it("签名库线路只给出 ByteVC2 档时继续走后面的线路；都拿不到时以 ByteVC2 作为原因", async () => {
    sdk = fakeSdk({
      videos: [
        {
          video: VIDS[5]!,
          model: {
            video_list: [
              {
                main_url: SDK_URL,
                video_meta: { definition: "1080p", codec_type: "bytevc2", vwidth: 1080, vheight: 1924 },
                encrypt_info: { encrypt: true },
              },
            ],
          },
          contentKeys: [""],
        },
      ],
    });
    const link = await adapter.playLink("77000005", 6, "auto", "u1");
    expect(link.unplayable).toBe(true);
    expect(link.codec).toBe("bytevc2");
    expect(link.unplayableReason).toContain("ByteVC2");
    expect(webCalls()).toBeGreaterThan(0);
  });

  it("签名库线路给出的地址不在视频 CDN 白名单内时不采用", async () => {
    sdk = fakeSdk({ videos: [sdkVideo("https://evil.example.com/a.mp4")] });
    publicFallbackOk = true;
    const link = await adapter.playLink("77000006", 1, "auto", "u1");
    expect(link.url).toBe("https://v.qznovelvod.com/web/ep.mp4");
  });

  it("全部线路都没拿到时如实说明每条线路的原因", async () => {
    sdk = fakeSdk({ error: new Error("boom") });
    const link = await adapter.playLink("77000007", 6, "auto", "u1");
    expect(link.unplayable).toBe(true);
    const reason = link.unplayableReason ?? "";
    expect(reason).toContain("签名库:SDK_REJECTED: playback-send");
    expect(reason).toContain("官网:SEO_MISMATCH");
    expect(reason).toContain("兜底:UPSTREAM_public_fallback_unavailable");
  });
});

describe("红果批量取链", () => {
  it("签名库线路可用：8 集合成一批只请求一次，逐集取链只读缓存；下载项带密钥交给浏览器解密", async () => {
    sdk = fakeSdk({ videos: [sdkVideo()] });
    const items = await adapter.downloadLinks("77000008", [6], "auto", ["第6集.mp4"]);
    expect(items).toEqual([
      {
        ep: 6,
        url: SDK_URL,
        fileName: "第6集.mp4",
        ok: true,
        reason: undefined,
        encrypted: true,
        key: KEY,
      },
    ]);
    expect(sdk!.resolveMany).toHaveBeenCalledTimes(1);
    expect(sdk!.resolveMany).toHaveBeenCalledWith(["606"]);
    expect(sdk!.cached).toHaveBeenCalledWith("606");
    expect(webCalls()).toBe(0);
  });

  it("明文档的下载项不带密钥", async () => {
    sdk = fakeSdk({ error: new Error("down") });
    publicFallbackOk = true;
    const items = await adapter.downloadLinks("77000012", [1], "auto", ["第1集.mp4"]);
    expect(items).toEqual([{ ep: 1, url: "https://v.qznovelvod.com/web/ep.mp4", fileName: "第1集.mp4", ok: true, reason: undefined }]);
  });

  it("签名库线路整批失败：剩下的集只走官网线路，不再逐集打扰签名服务", async () => {
    sdk = fakeSdk({ error: new Error("down") });
    publicFallbackOk = true;
    const items = await adapter.downloadLinks("77000009", [1, 2, 3], "auto", []);
    expect(sdk!.resolveMany).toHaveBeenCalledTimes(1);
    expect(items.map((it) => it.url)).toEqual(Array(3).fill("https://v.qznovelvod.com/web/ep.mp4"));
  });

  it("连续 3 集各线路都取不到后，其余集不再请求上游", async () => {
    const before = fetchMock.mock.calls.length;
    const items = await adapter.downloadLinks("77000010", [1, 2, 3, 4, 5, 6, 7, 8], "auto", []);
    // 前 3 集：每集官网直链页 1 次 + 兜底接口 1 次（分集列表那次已按剧号缓存前的首次读取另计）
    expect(fetchMock.mock.calls.length - before).toBe(1 + 3 * 2);
    expect(items.map((it) => it.ok)).toEqual(Array(8).fill(false));
    expect(items.slice(0, 3).map((it) => it.reason)).toEqual(Array(3).fill(items[0]!.reason));
    expect(items[0]!.reason).toContain("签名库:未启用");
    expect(items.slice(3).every((it) => it.reason?.includes("未再请求上游"))).toBe(true);
  });

  it("线路恢复后重新计数：失败不会因为中间隔了成功的集而累计", async () => {
    let fallbackCall = 0;
    const orig = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      if (u.pathname === "/api/video/protected/fallback-play-info") {
        fallbackCall += 1;
        publicFallbackOk = fallbackCall !== 1;
      }
      return orig(input);
    });
    const items = await adapter.downloadLinks("77000011", [1, 2, 3, 4, 5], "auto", []);
    expect(items.map((it) => it.ok)).toEqual([false, true, true, true, true]);
    expect(fallbackCall).toBe(5);
  });
});

describe("官网只列公开的前几集时（2026-11-27 起的页面形状）", () => {
  const fallbackBodies = () =>
    fetchMock.mock.calls
      .filter((call) => String(call[0]).includes("fallback-play-info"))
      .map((call) => JSON.parse(call[1].body as string));

  it("完整的编号表取自签名库线路；官网不公开的集经它取到带密钥的档", async () => {
    pageShape = "token";
    sdk = fakeSdk({ vids: APP_VIDS, videos: [sdkVideo(SDK_URL, "7006")] });
    const link = await adapter.playLink("77000020", 6, "auto", "u1");
    expect(link.unplayable).toBeFalsy();
    expect(link.url).toBe(SDK_URL);
    expect(link.variants[0]).toMatchObject({ encrypted: true, key: KEY });
    expect(sdk!.episodeVids).toHaveBeenCalledWith("77000020");
    expect(sdk!.resolveMany).toHaveBeenCalledWith(["7006", "7007", "7008", "7009", "7010"]);
    expect(webCalls()).toBe(0);
  });

  it("同一部剧的编号表只向签名库线路要一次", async () => {
    pageShape = "token";
    sdk = fakeSdk({ vids: APP_VIDS, videos: [sdkVideo(SDK_URL, "7006"), sdkVideo(SDK_URL, "7007")] });
    await adapter.playLink("77000026", 6, "auto", "u1");
    await adapter.playLink("77000026", 7, "auto", "u1");
    expect(sdk!.episodeVids).toHaveBeenCalledTimes(1);
  });

  it("没装签名库线路：公开的前几集照常走官网线路（混淆串直接能用），其余集说明缺的是这条线路", async () => {
    pageShape = "token";
    publicFallbackOk = true;
    const first = await adapter.playLink("77000021", 1, "auto", "u1");
    expect(first.url).toBe("https://v.qznovelvod.com/web/ep.mp4");
    expect(fallbackBodies()).toEqual([{ item_id: TOKENS[0] }]);

    const sixth = await adapter.playLink("77000021", 6, "auto", "u1");
    expect(sixth.unplayable).toBe(true);
    expect(sixth.unplayableReason).toContain("官网只公开前 5 集");
    expect(sixth.unplayableReason).toContain("未安装");
    // 没有编号的集不去打扰官网线路
    expect(fallbackBodies()).toHaveLength(1);
  });

  it("签名库线路取不到编号表：公开的前几集照常可播，其余集的原因里带出失败原因", async () => {
    pageShape = "token";
    sdk = fakeSdk({ error: new Error("boom") });
    publicFallbackOk = true;
    const second = await adapter.playLink("77000022", 2, "auto", "u1");
    expect(second.url).toBe("https://v.qznovelvod.com/web/ep.mp4");
    expect(fallbackBodies()).toEqual([{ item_id: TOKENS[1] }]);

    const sixth = await adapter.playLink("77000022", 6, "auto", "u1");
    expect(sixth.unplayable).toBe(true);
    expect(sixth.unplayableReason).toContain("官网只公开前 5 集");
    expect(sixth.unplayableReason).toContain("SDK_REJECTED");
  });

  it("分集列表不等签名库线路：线路可用时，官网没列出的已更新集不标锁定，也不为列表去要编号表", async () => {
    pageShape = "token";
    sdk = fakeSdk({ vids: APP_VIDS });
    const full = await adapter.detail("77000023");
    expect(full.episodes.map((e) => [e.ep, e.locked])).toEqual(
      Array.from({ length: 10 }, (_, i) => [i + 1, false]),
    );
    expect(sdk!.episodeVids).not.toHaveBeenCalled();
  });

  it("没装签名库线路：官网不公开的集标明缺的是这条线路，而不是笼统的「未更新」", async () => {
    pageShape = "token";
    const bare = await adapter.detail("77000024");
    expect(bare.episodes.slice(0, 5).map((e) => e.locked)).toEqual(Array(5).fill(false));
    expect(bare.episodes.slice(5).every((e) => e.locked && e.lockedReason?.includes("官网只公开前 5 集"))).toBe(true);
  });

  it("连载剧没更新的集，即使线路可用也照旧锁定", async () => {
    pageShape = "token";
    sdk = fakeSdk({ vids: APP_VIDS });
    seriesOverrides.set("77000031", {
      episode_right_text: "更新至8集",
      series_episode_info: { episode_cnt: 8, episode_total_cnt: 10, series_status: 1 },
    });
    const serial = await adapter.detail("77000031");
    expect(serial.episodes.map((e) => [e.ep, e.locked])).toEqual(
      Array.from({ length: 10 }, (_, i) => [i + 1, i >= 8]),
    );
    expect(serial.episodes[8]!.lockedReason).toBeUndefined();
  });

  it("详情页打开后预先备好编号表（不等待）：随后的点播不必再向签名库线路要", async () => {
    pageShape = "token";
    sdk = fakeSdk({ vids: APP_VIDS, videos: [sdkVideo(SDK_URL, "7006")] });
    const prefetch = adapter.prefetchPlay!.bind(adapter);
    prefetch("77000032");
    await vi.waitFor(() => expect(sdk!.episodeVids).toHaveBeenCalledTimes(1));
    const link = await adapter.playLink("77000032", 6, "auto", "u1");
    expect(link.url).toBe(SDK_URL);
    expect(sdk!.episodeVids).toHaveBeenCalledTimes(1);
  });

  it("预先备编号表时签名库线路失败：不抛错，也不影响之后按官网线路播公开的集", async () => {
    pageShape = "token";
    sdk = fakeSdk({ error: new Error("boom") });
    publicFallbackOk = true;
    const prefetch = adapter.prefetchPlay!.bind(adapter);
    expect(() => prefetch("77000033")).not.toThrow();
    await vi.waitFor(() => expect(sdk!.describe).toHaveBeenCalled());
    const first = await adapter.playLink("77000033", 1, "auto", "u1");
    expect(first.url).toBe("https://v.qznovelvod.com/web/ep.mp4");
  });

  it("页面自己给了完整编号表时，预先准备不会去打扰签名库线路", async () => {
    sdk = fakeSdk({ vids: APP_VIDS });
    const prefetch = adapter.prefetchPlay!.bind(adapter);
    prefetch("77000034");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sdk!.episodeVids).not.toHaveBeenCalled();
  });

  it("批量下载：编号表只向签名库线路要一次，按批要模型时用的是纯数字编号", async () => {
    pageShape = "token";
    sdk = fakeSdk({
      vids: APP_VIDS,
      videos: ["7005", "7006", "7007"].map((video) => sdkVideo(`${SDK_URL}?v=${video}`, video)),
    });
    const items = await adapter.downloadLinks("77000027", [5, 6, 7], "auto", []);
    expect(sdk!.episodeVids).toHaveBeenCalledTimes(1);
    expect(sdk!.resolveMany).toHaveBeenCalledWith(["7005", "7006", "7007"]);
    expect(items.map((it) => [it.ep, it.ok])).toEqual([
      [5, true],
      [6, true],
      [7, true],
    ]);
  });
});

describe("官网直链只是试看流时", () => {
  it("页面标了「受保护播放」就不拿 SEO 地址当整集，改走公开兜底接口", async () => {
    pageShape = "token";
    seoModes.set("77000028", "trial");
    publicFallbackOk = true;
    const link = await adapter.playLink("77000028", 1, "auto", "u1");
    expect(link.url).toBe("https://v.qznovelvod.com/web/ep.mp4");
  });

  it("页面没标「受保护播放」时 SEO 地址就是整集，照常采用", async () => {
    pageShape = "token";
    seoModes.set("77000029", "full");
    const link = await adapter.playLink("77000029", 1, "auto", "u1");
    expect(link.url).toBe(`https://hongguoduanju.com/video/public/${TOKENS[0]}/360p.mp4`);
    expect(link.variants).toHaveLength(1);
  });

  it("兜底接口也拿不到时不拿试看流凑数，原因里如实写明", async () => {
    pageShape = "token";
    seoModes.set("77000030", "trial");
    const link = await adapter.playLink("77000030", 1, "auto", "u1");
    expect(link.unplayable).toBe(true);
    expect(link.unplayableReason).toContain("官网:只有试看流");
    expect(link.unplayableReason).toContain("兜底:UPSTREAM_public_fallback_unavailable");
  });
});

describe("滑动窗口预取、官网风控降级与瞬态失败不缓存", () => {
  it("官网直链页返回 __ac_nonce/TTGCaptcha 风控页时 reason 记为 WEB_RISK_CONTROL 而非 PLAYER_SCHEMA", async () => {
    fetchMock.mockImplementation(async () =>
      new Response("<html><script>var __ac_nonce='abc';TTGCaptcha.init({});</script></html>", { status: 200 }),
    );
    await expect(fetchWebPlayUrl("77000096", TOKENS[0]!)).resolves.toEqual({
      url: null,
      protectedPlayback: false,
      reason: "WEB_RISK_CONTROL",
    });
  });

  it("点播按 8 集滑动窗口批量预取：第 1 集一次取 1-8 集，第 2-8 集零次请求上游，第 9 集取 9-10 集", async () => {
    pageShape = "token";
    sdk = fakeSdk({
      vids: APP_VIDS,
      videos: APP_VIDS.map((vid) => sdkVideo(`${SDK_URL}?v=${vid}`, vid)),
    });
    const first = await adapter.playLink("77000090", 1, "auto", "u1");
    expect(first.url).toBe(`${SDK_URL}?v=7001`);
    expect(sdk!.resolveMany).toHaveBeenCalledTimes(1);
    expect(sdk!.resolveMany).toHaveBeenLastCalledWith(APP_VIDS.slice(0, 8));

    for (let ep = 2; ep <= 8; ep++) {
      const link = await adapter.playLink("77000090", ep, "auto", "u1");
      expect(link.url).toBe(`${SDK_URL}?v=${APP_VIDS[ep - 1]}`);
    }
    expect(sdk!.resolveMany).toHaveBeenCalledTimes(1);

    const ninth = await adapter.playLink("77000090", 9, "auto", "u1");
    expect(ninth.url).toBe(`${SDK_URL}?v=7009`);
    expect(sdk!.resolveMany).toHaveBeenCalledTimes(2);
    expect(sdk!.resolveMany).toHaveBeenLastCalledWith(APP_VIDS.slice(8, 10));
  });

  it("官网返回 __ac_nonce/TTGCaptcha 风控页时：启用签名库仍可走 episodeVids 播放，未启用则抛 WEB_RISK_CONTROL", async () => {
    const orig = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      if (u.pathname.startsWith("/player/")) {
        return new Response("<html><script>var __ac_nonce='abc';TTGCaptcha.init({});</script></html>", { status: 200 });
      }
      return orig(input);
    });

    sdk = fakeSdk({ vids: APP_VIDS, videos: [sdkVideo(SDK_URL, "7006")] });
    const ok = await adapter.playLink("77000091", 6, "auto", "u1");
    expect(ok.url).toBe(SDK_URL);

    sdk = null;
    await expect(adapter.playLink("77000092", 1, "auto", "u1")).rejects.toThrow("WEB_RISK_CONTROL");
  });

  it("签名库 episodeVids 瞬态失败不进缓存：下次点播重新请求并成功", async () => {
    pageShape = "token";
    let calls = 0;
    sdk = {
      ...fakeSdk({ vids: APP_VIDS, videos: [sdkVideo(SDK_URL, "7006")] }),
      episodeVids: vi.fn(async () => {
        calls += 1;
        if (calls === 1) throw new Error("transient");
        return APP_VIDS;
      }),
    };

    const first = await adapter.playLink("77000093", 6, "auto", "u1");
    expect(first.unplayable).toBe(true);

    const second = await adapter.playLink("77000093", 6, "auto", "u1");
    expect(second.url).toBe(SDK_URL);
    expect(sdk.episodeVids).toHaveBeenCalledTimes(2);
  });

  it("refresh=true 时仅清掉当前集模型缓存并重取，同批其余集仍走缓存", async () => {
    pageShape = "token";
    sdk = fakeSdk({
      vids: APP_VIDS,
      videos: APP_VIDS.map((vid) => sdkVideo(`${SDK_URL}?v=${vid}`, vid)),
    });
    await adapter.playLink("77000094", 1, "auto", "u1");
    expect(sdk!.resolveMany).toHaveBeenCalledTimes(1);

    await adapter.playLink("77000094", 2, "auto", "u1");
    expect(sdk!.resolveMany).toHaveBeenCalledTimes(1);

    await adapter.playLink("77000094", 2, "auto", "u1", { refresh: true });
    expect(sdk!.invalidate).toHaveBeenCalledWith("7002");
    expect(sdk!.resolveMany).toHaveBeenCalledTimes(2);
    expect(sdk!.resolveMany).toHaveBeenLastCalledWith(APP_VIDS.slice(1, 9));

    await adapter.playLink("77000094", 3, "auto", "u1");
    expect(sdk!.resolveMany).toHaveBeenCalledTimes(2);
  });

  it("并发取链互不串扰：一条 ByteVC2 与一条签名拒绝同时进行时各自保留真实原因", async () => {
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const base = fakeSdk();
    sdk = {
      ...base,
      resolveMany: vi.fn(async (videos: readonly string[]) => {
        if (videos.includes("606")) {
          await gateA;
          const onlyBytevc2: SdkVideo = {
            video: "606",
            model: {
              video_list: [
                {
                  main_url: SDK_URL,
                  video_meta: { definition: "1080p", codec_type: "bytevc2", vwidth: 1080, vheight: 1924 },
                  encrypt_info: { encrypt: true },
                },
              ],
            },
            contentKeys: [""],
          };
          return { videos: new Map([["606", onlyBytevc2]]), userAgent: "ua" };
        }
        throw new Error("boom");
      }),
    };

    const reqA = adapter.playLink("77000095", 6, "auto", "u1");
    await vi.waitFor(() => expect(sdk!.resolveMany).toHaveBeenCalledTimes(1));
    const reqB = adapter.playLink("77000096", 7, "auto", "u1");
    const resB = await reqB;
    releaseA();
    const resA = await reqA;

    expect(resA.unplayable).toBe(true);
    expect(resA.codec).toBe("bytevc2");
    expect(resA.unplayableReason).toContain("ByteVC2");
    expect(resB.unplayable).toBe(true);
    expect(resB.codec).toBe("");
    expect(resB.unplayableReason).toContain("签名库:SDK_REJECTED");
  });

  it("签名服务降级时公开集直接走官网快速兜底，非公开集或 refresh 仍尝试签名服务", async () => {
    pageShape = "token";
    publicFallbackOk = true;
    sdk = fakeSdk({ vids: APP_VIDS, videos: [sdkVideo(SDK_URL, "7001"), sdkVideo(SDK_URL, "7006")], degraded: true });

    const pub = await adapter.playLink("77000097", 1, "auto", "u1");
    expect(pub.url).toBe("https://v.qznovelvod.com/web/ep.mp4");
    expect(sdk!.episodeVids).not.toHaveBeenCalled();
    expect(sdk!.resolveMany).not.toHaveBeenCalled();

    const nonPub = await adapter.playLink("77000098", 6, "auto", "u1");
    expect(nonPub.url).toBe(SDK_URL);
    expect(sdk!.episodeVids).toHaveBeenCalledWith("77000098");

    const refreshed = await adapter.playLink("77000099", 1, "auto", "u1", { refresh: true });
    expect(refreshed.url).toBe(SDK_URL);
    expect(sdk!.resolveMany).toHaveBeenCalled();
  });

  it("downloadLinks 指定 720P 时实际下发 720P 档位而非恒定 1080P，且非法 backupUrl 被剥离", async () => {
    const url720 = "https://v95-reading-video.qznovelvod.com/sdk/720.mp4";
    sdk = fakeSdk({
      videos: [
        {
          video: VIDS[5]!,
          model: {
            video_list: [
              {
                main_url: SDK_URL,
                backup_url_1: "http://127.0.0.1/evil.mp4",
                video_meta: { definition: "1080p", codec_type: "h264", vwidth: 1080, vheight: 1920 },
                encrypt_info: { encrypt: true },
              },
              {
                main_url: url720,
                backup_url_1: "http://10.0.0.1/evil-backup.mp4",
                video_meta: { definition: "720p", codec_type: "h264", vwidth: 720, vheight: 1280 },
                encrypt_info: { encrypt: true },
              },
            ],
          },
          contentKeys: [KEY, "0123456789abcdef0123456789abcdef"],
        },
      ],
    });
    assertPublicHttpUrlMock.mockImplementation(async (u: string) => ({
      ok: !u.includes("127.0.0.1") && !u.includes("10.0.0.1"),
    }));

    const items = await adapter.downloadLinks("77000100", [6], "720P", ["第6集.mp4"]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      ep: 6,
      ok: true,
      url: url720,
      encrypted: true,
      key: "0123456789abcdef0123456789abcdef",
    });
    expect(items[0]!.backupUrl).toBeUndefined();
  });

  it("fetchSeriesDetail 并行发起 /player/ 与 /detail 请求（不串行阻塞）", async () => {
    let releasePlayer!: () => void;
    const playerGate = new Promise<void>((resolve) => (releasePlayer = resolve));
    const seenPaths: string[] = [];

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      seenPaths.push(u.pathname);
      if (u.pathname.startsWith("/player/")) {
        await playerGate;
        return playerPage("77000101");
      }
      if (u.pathname === "/detail") {
        return new Response(
          `<script>window._ROUTER_DATA=${JSON.stringify({
            loaderData: {
              "detail_(77000101)/page": {
                seriesSocialInfo: { rating: "8.9", rating_count: "100", series_like_count: "200", hot_score_data: { text: "9.5万" } },
                seriesDetail: { series_id: "77000101" },
              },
            },
          })};</script>`,
        );
      }
      throw new Error(`unexpected ${input}`);
    });

    const p = fetchSeriesDetail("77000101");
    await vi.waitFor(() => expect(seenPaths).toContain("/detail"));
    expect(seenPaths).toContain("/player/77000101");
    releasePlayer();
    const detail = await p;
    expect(detail.publicData.score).toBe(8.9);
    expect(detail.summary.heat).toBe("9.5万");
  });
});
