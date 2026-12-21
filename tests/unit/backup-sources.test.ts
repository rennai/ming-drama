import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 取链前的公网校验要做域名解析，测试里直接放行
vi.mock("@/lib/media-guard", () => ({ assertPublicHttpUrl: vi.fn(async () => ({ ok: true })) }));

import { adapter as hema } from "@/lib/source/hema";
import { adapter as xifan } from "@/lib/source/xifan";
import { adapter as overseas, extractNextData } from "@/lib/source/overseas";
import { makeAdapter as makeAppleCms, parseVodPlayUrl } from "@/lib/source/applecms";

/**
 * 西饭、河马取数（行为规格 docs/source-spec.md §10.1、§10.2；2026-11-24 上游结构）。
 * 拦掉 fetch，按预设响应核对请求地址、参数与解析结果（数据为按真实结构缩写的样例）。
 */

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
/** 河马页面：数据在 __NEXT_DATA__ 的 props.pageProps */
const hemaPage = (pageProps: Record<string, unknown>) =>
  new Response(
    `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: { pageProps },
    })}</script><script>after()</script></html>`,
  );
/** 西饭：内容按 elements 分块（直接作为响应） */
const xfBlock = (dataType: string, contents: unknown[]) =>
  json({ ret: 0, result: { elements: [{ dataType, contents }] } });

const xfDrama = (over: Record<string, unknown> = {}) => ({
  duanjuId: "ep1",
  title: "样例剧",
  coverImageUrl: "https://img.example/1.jpg",
  desc: "简介",
  total: 12,
  updateStatus: "over",
  source: "huabo",
  categories: ["都市", "逆袭"],
  status: "up",
  playViewText: "9.6万",
  ...over,
});

const hmItem = (over: Record<string, unknown> = {}) => ({
  bookId: "41000000001",
  bookName: "样例剧",
  coverWap: "https://img.example/1.jpg",
  introduction: "简介",
  bookTypeThree: [{ id: 1, name: "都市" }],
  totalChapterNum: 12,
  followCount: "7.89万",
  status: 1,
  statusDesc: "完本",
  ...over,
});

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const lastUrl = () => String(fetchMock.mock.calls[fetchMock.mock.calls.length - 1]?.[0]);
const paramsOf = (url: string) => new URL(url).searchParams;

describe("西饭", () => {
  it("题材是 8 个快捷分类，没有排序", () => {
    expect(xifan.categories()).toEqual([
      "都市",
      "青春",
      "现代言情",
      "豪门",
      "大女主",
      "逆袭",
      "打脸虐渣",
      "穿越",
    ]);
    expect(xifan.sorts()).toEqual([]);
  });

  it("目录：按分类请求列表并规范化条目（下架不展示、同剧去重、带高亮标记的标题去掉标记）", async () => {
    fetchMock.mockImplementation(async () =>
      xfBlock("aggregationPage", [
        { duanjuVo: xfDrama({ title: "女<tag>总裁</tag>" }) },
        { duanjuVo: xfDrama({ updateStatus: "updating" }) },
        { duanjuVo: xfDrama({ status: "down" }) },
        { duanjuVo: xfDrama() },
        { duanjuVo: xfDrama({ duanjuId: "ep2", source: "jiuzhou" }) },
      ]),
    );
    const r = await xifan.catalog({ category: "豪门", page: 1, sort: "hot" });
    const url = lastUrl();
    expect(url.startsWith("https://xifan-api-cn.youlishipin.com/xifan/drama/portalPage?")).toBe(
      true,
    );
    expect(paramsOf(url).get("reqType")).toBe("aggregationPage");
    expect(paramsOf(url).get("categoryId")).toBe("81");
    expect(paramsOf(url).get("categoryNames")).toBe("豪门");
    expect(paramsOf(url).get("categoryVersion")).toBe("1");
    expect(paramsOf(url).get("offset")).toBe("0");
    expect(r.items.map((d) => d.id)).toEqual(["huabo:ep1", "jiuzhou:ep2"]);
    expect(r.items[0]).toMatchObject({
      source: "xifan",
      title: "女总裁",
      tags: ["都市", "逆袭"],
      status: "fin",
      totalEps: 12,
      heat: "9.6万",
    });
    expect(r.hasMore).toBe(false);
  });

  it("目录：翻页按每页 30 条推进；不认识的题材回落到都市", async () => {
    fetchMock.mockImplementation(async () => xfBlock("aggregationPage", []));
    await xifan.catalog({ category: "逆袭", page: 2, sort: "hot" });
    expect(paramsOf(lastUrl()).get("offset")).toBe("30");
    expect(paramsOf(lastUrl()).get("categoryId")).toBe("79");
    await xifan.catalog({ category: "不存在的题材", page: 1, sort: "hot" });
    expect(paramsOf(lastUrl()).get("categoryNames")).toBe("都市");
  });

  it("搜索：取 dramaSearchList 块里的条目", async () => {
    fetchMock.mockImplementation(async () =>
      xfBlock("dramaSearchList", [{ duanjuVo: xfDrama({ title: "替<tag>身</tag>总裁" }) }]),
    );
    const r = await xifan.search("总裁");
    expect(paramsOf(lastUrl()).get("keyword")).toBe("总裁");
    expect(r.items.map((d) => d.title)).toEqual(["替身总裁"]);
  });

  it("详情与取链：来源与剧集号分开传；缺集、未解锁的集不可播", async () => {
    fetchMock.mockImplementation(async () =>
      json({
        ret: 0,
        result: xfDrama({
          episodeList: [
            { index: 1, unlock: true, bizType: "missEpisode" },
            { index: 2, title: "第 2 集", unlock: true, playUrl: "https://video.example/2.mp4" },
            { index: 3, title: "第 3 集", unlock: false },
          ],
        }),
      }),
    );
    const d = await xifan.detail("huabo:ep1");
    expect(paramsOf(lastUrl()).get("source")).toBe("huabo");
    expect(paramsOf(lastUrl()).get("duanjuId")).toBe("ep1");
    expect(d.summary.id).toBe("huabo:ep1");
    expect(d.desc).toBe("简介");
    expect(d.episodes.map((e) => [e.ep, e.locked, e.lockedReason])).toEqual([
      [1, true, "缺集"],
      [2, false, undefined],
      [3, true, "付费内容（未解锁）"],
    ]);
    expect((await xifan.playLink("huabo:ep1", 2, "auto", "u1")).url).toBe(
      "https://video.example/2.mp4",
    );
    expect((await xifan.playLink("huabo:ep1", 3, "auto", "u1")).unplayable).toBe(true);
  });

  it("接口返回失败码或剧集号格式不对时抛错", async () => {
    fetchMock.mockImplementation(async () => json({ ret: 1400, errmsg: "无效的请求" }));
    await expect(xifan.catalog({ category: "穿越", page: 3, sort: "hot" })).rejects.toThrow(
      "XIFAN_RET_1400",
    );
    await expect(xifan.detail("没有冒号的编号")).rejects.toThrow("XIFAN_BAD_ID");
  });
});

describe("河马", () => {
  it("题材是全部分类，首项为「全部」；没有排序", () => {
    const cats = hema.categories();
    expect(cats[0]).toBe("全部");
    expect(new Set(cats).size).toBe(cats.length);
    expect(hema.sorts()).toEqual([]);
  });

  it("目录：按分类和页码拼地址，按总页数判断还有下一页", async () => {
    fetchMock.mockImplementation(async () =>
      hemaPage({
        bookList: [hmItem(), hmItem({ bookId: "41000000002", statusDesc: "连载中" })],
        pages: 40,
        page: 1,
      }),
    );
    const r = await hema.catalog({ category: "全部", page: 1, sort: "hot" });
    expect(lastUrl()).toBe("https://www.kuaikaw.cn/browse/0");
    expect(r.items[0]).toMatchObject({
      id: "41000000001",
      source: "hema",
      title: "样例剧",
      status: "fin",
      totalEps: 12,
      heat: "7.89万",
      tags: ["都市"],
    });
    expect(r.items[1]?.status).toBe("serial");
    expect(r.hasMore).toBe(true);
    await hema.catalog({ category: "萌宝", page: 40, sort: "hot" });
    expect(lastUrl()).toBe("https://www.kuaikaw.cn/browse/589-1175/40");
  });

  it("详情与取链：付费集不可播，免费集优先取 720p", async () => {
    fetchMock.mockImplementation(async () =>
      hemaPage({
        bookInfoVo: hmItem(),
        chapterList: [
          {
            chapterIndex: 1,
            chapterName: "第一集",
            isCharge: "0",
            chapterVideoVo: {
              mp4: "https://v.example/1.mp4",
              mp4720p: "https://v.example/1-720.mp4",
            },
          },
          { chapterIndex: 2, chapterName: "第二集", isCharge: "1" },
        ],
      }),
    );
    const d = await hema.detail("41000000001");
    expect(lastUrl()).toBe("https://www.kuaikaw.cn/drama/41000000001");
    expect(d.episodes.map((e) => [e.ep, e.locked, e.lockedReason])).toEqual([
      [1, false, undefined],
      [2, true, "付费内容"],
    ]);
    expect((await hema.playLink("41000000001", 1, "auto", "u1")).url).toBe(
      "https://v.example/1-720.mp4",
    );
    expect((await hema.playLink("41000000001", 2, "auto", "u1")).unplayable).toBe(true);
  });

  it("搜索：请求体 index 从 1 起，取 data.bookList", async () => {
    fetchMock.mockImplementation(async () =>
      json({
        retCode: 0,
        data: { isMore: 1, totalSize: 1, bookList: [hmItem({ bookName: "借壳总裁" })] },
      }),
    );
    const r = await hema.search("总裁");
    const [, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(lastUrl()).toBe("https://www.kuaikaw.cn/seo/video/6007");
    expect(JSON.parse(String(init.body))).toEqual({ sourceType: 1, keyword: "总裁", index: 1 });
    expect(r.items.map((d) => d.title)).toEqual(["借壳总裁"]);
  });

  it("页面里没有剧集数据时抛错", async () => {
    fetchMock.mockImplementation(async () => hemaPage({}));
    await expect(hema.detail("41000000009")).rejects.toThrow("HEMA_NOT_FOUND");
  });
});

describe("海外源（ReelShort）", () => {
  it("extractNextData 正确按 </script> 截取 JSON（无后续 script 标签时也不截破）", () => {
    const html = `<html><body><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"ok":1}}}</script><div>tail</div></body></html>`;
    expect(extractNextData(html)?.props?.pageProps).toEqual({ ok: 1 });
  });

  it("catalog 按每页 30 条服务端切片分页，翻页复用缓存不重复抓首页", async () => {
    const shelf = Array.from({ length: 65 }, (_, i) => ({
      bookId: `bk-${i + 1}`,
      bookName: `Drama ${i + 1}`,
      cover: `https://img.example/${i + 1}.jpg`,
      totalChapter: 40,
    }));
    fetchMock.mockImplementation(async () =>
      new Response(
        `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
          props: { pageProps: { webInfo: { bookShelfList: shelf } } },
        })}</script></html>`,
      ),
    );

    const p1 = await overseas.catalog({ category: "", page: 1, sort: "hot" });
    expect(p1.items).toHaveLength(30);
    expect(p1.items[0]?.id).toBe("bk-1");
    expect(p1.hasMore).toBe(true);
    expect(p1.page).toBe(1);

    const p2 = await overseas.catalog({ category: "", page: 2, sort: "hot" });
    expect(p2.items).toHaveLength(30);
    expect(p2.items[0]?.id).toBe("bk-31");
    expect(p2.hasMore).toBe(true);

    const p3 = await overseas.catalog({ category: "", page: 3, sort: "hot" });
    expect(p3.items).toHaveLength(5);
    expect(p3.items[0]?.id).toBe("bk-61");
    expect(p3.hasMore).toBe(false);

    // 三页共用一次首页抓取
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("playLink 使用 detail 中的真实 chapterId 而非集号", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/movie/x-")) {
        return new Response(
          `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
            props: {
              pageProps: {
                drama: {
                  bookInfo: { bookId: "bk1", bookName: "Test", totalChapter: 2 },
                  chapterList: [
                    { chapterId: 9001, number: 1, isLock: false },
                    { chapterId: 9002, number: 2, isLock: false },
                  ],
                },
              },
            },
          })}</script></html>`,
        );
      }
      return new Response(
        `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
          props: {
            pageProps: {
              episode: { videoUrl: "https://cdn.example/ep2.mp4", locked: false },
            },
          },
        })}</script></html>`,
      );
    });
    const r = await overseas.playLink("bk1", 2, "auto", "u1");
    expect(lastUrl()).toContain("/episodes/episode-2-x-bk1-9002?play_time=1");
    expect(r.url).toBe("https://cdn.example/ep2.mp4");
  });

  it("detail 缺少 bookInfo.bookId 时抛出 RS_NOT_FOUND", async () => {
    fetchMock.mockImplementation(async () =>
      new Response('<html><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{}}}</script></html>'),
    );
    await expect(overseas.detail("missing")).rejects.toThrow("RS_NOT_FOUND");
  });
});

describe("多源细节回归（AppleCMS 多源/连载集数）", () => {
  it("parseVodPlayUrl 优先含 .mp4 的源组且 URL 含 $ 不截断", async () => {
    const raw =
      "第1集$https://hls.example/1.m3u8$$$第1集$https://cdn.example/ep1$sig=1.mp4#第2集$https://cdn.example/ep2.mp4";
    expect(parseVodPlayUrl(raw)).toEqual([
      { name: "第1集", url: "https://cdn.example/ep1$sig=1.mp4" },
      { name: "第2集", url: "https://cdn.example/ep2.mp4" },
    ]);

    const cms = makeAppleCms({ id: "c1", name: "测试源", api: "https://cms.example/api.php", enabled: true });
    fetchMock.mockImplementation(async () =>
      json({
        list: [{ vod_id: 99, vod_name: "测试剧", vod_pic: "", vod_play_url: raw }],
      }),
    );
    const link = await cms.playLink("99", 1, "auto", "u1");
    expect(link.url).toBe("https://cdn.example/ep1$sig=1.mp4");
  });

  it("西饭与河马连载剧 totalEps 为 0，避免被误标已完结", async () => {
    fetchMock.mockImplementationOnce(async () =>
      json({ ret: 0, result: xfDrama({ updateStatus: "updating", total: 20 }) }),
    );
    const xfDetail = await xifan.detail("huabo:ep1");
    expect(xfDetail.summary.status).toBe("serial");
    expect(xfDetail.summary.totalEps).toBe(0);
    expect(xfDetail.summary.updatedEps).toBe(20);

    fetchMock.mockImplementationOnce(async () =>
      hemaPage({ bookInfoVo: hmItem({ statusDesc: "连载中", totalChapterNum: 15 }), chapterList: [] }),
    );
    const hmDetail = await hema.detail("41000000001");
    expect(hmDetail.summary.status).toBe("serial");
    expect(hmDetail.summary.totalEps).toBe(0);
    expect(hmDetail.summary.updatedEps).toBe(15);
  });

  it("西饭、河马、AppleCMS downloadLinks 批量 5 集均只发 1 次上游详情请求", async () => {
    const eps = [1, 2, 3, 4, 5];
    const names = eps.map((e) => `ep${e}.mp4`);

    fetchMock.mockImplementation(async () =>
      json({
        ret: 0,
        result: xfDrama({
          episodeList: eps.map((index) => ({
            index,
            unlock: true,
            playUrl: `https://video.example/xf/${index}.mp4`,
          })),
        }),
      }),
    );
    const xfRes = await xifan.downloadLinks("huabo:ep1", eps, "auto", names);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(xfRes.every((it) => it.ok)).toBe(true);

    fetchMock.mockClear();
    fetchMock.mockImplementation(async () =>
      hemaPage({
        bookInfoVo: hmItem(),
        chapterList: eps.map((chapterIndex) => ({
          chapterIndex,
          isCharge: "0",
          chapterVideoVo: { mp4720p: `https://video.example/hm/${chapterIndex}.mp4` },
        })),
      }),
    );
    const hmRes = await hema.downloadLinks("41000000001", eps, "auto", names);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(hmRes.every((it) => it.ok)).toBe(true);

    fetchMock.mockClear();
    const cms = makeAppleCms({ id: "c1", name: "测试源", api: "https://cms.example/api.php", enabled: true });
    fetchMock.mockImplementation(async () =>
      json({
        list: [
          {
            vod_id: 1,
            vod_name: "剧",
            vod_pic: "",
            vod_play_url: eps.map((e) => `第${e}集$https://video.example/cms/${e}.mp4`).join("#"),
          },
        ],
      }),
    );
    const cmsRes = await cms.downloadLinks("1", eps, "auto", names);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cmsRes.every((it) => it.ok)).toBe(true);
  });
});
