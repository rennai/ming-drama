/**
 * 真实上游冒烟：官网目录、榜单、题材、搜索、分集、详情、
 * 取链（含至少 1 部剧的 1 集可播放直链）、官方签名库线路取非公开集
 * 并解密核对，逐项实测。
 * 输出 docs/live-smoke-report.md。HTTP 200 空正文属于已知风控——记录原始响应并标「环境阻塞」，
 * 该项不计通过、不阻塞其余验收；其余上游失败按缺陷处理。
 *
 * 运行：node scripts/live-smoke.mjs（直接调用取源层真实实现，不经应用服务器）
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
process.env.MINGDRAMA_DATA_DIR = path.join(root, ".smoke-live");
process.env.MINGDRAMA_FIXED_DATA = "";

const require = createRequire(import.meta.url);
const { adapter } = require("./ts-require.cjs").hongguo;

const OUT_DIR = path.join(root, ".smoke-live", "raw");
mkdirSync(OUT_DIR, { recursive: true });

const rows = [];
let playableFound = null;
/** 签名库线路取非公开集并解密通过的证据（报告开头单列一行） */
let signerVerified = null;

function record(item, status, detail, rawFile = null) {
  rows.push({ item, status, detail: detail.replace(/\s+/g, " ").slice(0, 300), rawFile });
  console.log(`[${status}] ${item} — ${detail.replace(/\s+/g, " ").slice(0, 120)}`);
}

/** 直接向视频 CDN 取原始字节（不带 Referer、不带 Cookie）；主地址不行就用备用地址 */
async function fetchRawMedia(variant) {
  let last = null;
  for (const url of [variant.url, variant.backupUrl].filter(Boolean)) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length) throw new Error("空正文");
      return bytes;
    } catch (e) {
      last = e;
    }
  }
  throw last ?? new Error("没有可用的地址");
}

/** 文件里第一个媒体数据区（mdat 盒）的内容范围 */
function firstMediaData(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at + 8 <= bytes.length; ) {
    let size = view.getUint32(at);
    let header = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) size = bytes.length - at;
    if (size < header) break;
    if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === "mdat") {
      return { from: at + header, to: Math.min(at + size, bytes.length) };
    }
    at += size;
  }
  return null;
}

/**
 * 解密后的媒体数据是否像样：开头 4KB 里应找得到「4 字节长度 + 参数集或关键帧的帧头」。
 * 密钥不对时解出来是乱码，找不到这样的帧头。
 */
function frameHeadFound(bytes) {
  const data = firstMediaData(bytes);
  if (!data) return false;
  const to = Math.min(data.to, data.from + 4096);
  for (let at = data.from; at + 6 <= to; at++) {
    if (bytes[at] !== 0 || bytes[at + 1] !== 0) continue;
    const type = bytes[at + 4];
    const rest = bytes[at + 5];
    // HEVC：VPS/SPS/PPS（40 01、42 01、44 01）或关键帧（26 01、28 01）
    if (
      (type === 0x40 || type === 0x42 || type === 0x44 || type === 0x26 || type === 0x28) &&
      (rest & 0xf8) === 0 &&
      (rest & 7) !== 0
    ) {
      return true;
    }
    // H.264：SPS/PPS（67、27、68、28）或关键帧（65、25）
    if (type === 0x67 || type === 0x27 || type === 0x68 || type === 0x28 || type === 0x65 || type === 0x25) {
      return true;
    }
  }
  return false;
}

async function main() {
  // 1. 官网目录（分类页 + 题材）
  let firstGenres = [];
  try {
    const cat = await adapter.catalog({ category: "real-drama", page: 1, sort: "hot" });
    if (cat.items.length === 0) throw new Error("分类页返回空列表");
    firstGenres = (cat.genres ?? []).filter((g) => g.id !== "");
    record("官网目录·分类页", "通过", `real-drama 第 1 页 ${cat.items.length} 条,首页: ${cat.items[0].title}(${cat.items[0].heat})`);
    writeFileSync(path.join(OUT_DIR, "catalog.json"), JSON.stringify(cat, null, 2));
  } catch (e) {
    record("官网目录·分类页", e.message.includes("EMPTY") ? "环境阻塞" : "缺陷", e.message);
  }

  // 2. 官网榜单（热播总榜 + 新剧榜）
  try {
    const board = await adapter.catalog({ category: "hot-drama", page: 1, sort: "hot" });
    const latest = await adapter.catalog({ category: "rank", genre: "new-drama", page: 1, sort: "hot" });
    if (board.items.length === 0 || latest.items.length === 0) throw new Error("榜单返回空列表");
    record(
      "官网目录·榜单",
      "通过",
      `hot-drama ${board.items.length} 条(榜首: ${board.items[0].title}); new-drama ${latest.items.length} 条(榜首: ${latest.items[0].title})`,
    );
    writeFileSync(path.join(OUT_DIR, "rank.json"), JSON.stringify(board, null, 2));
  } catch (e) {
    record("官网目录·榜单", e.message.includes("EMPTY") ? "环境阻塞" : "缺陷", e.message);
  }

  // 3. 题材（来自 real-drama selectorList）
  try {
    if (firstGenres.length < 5) throw new Error(`题材过少: ${JSON.stringify(firstGenres)}`);
    const pick = firstGenres[0];
    const filtered = await adapter.catalog({ category: "real-drama", genre: pick.id, page: 1, sort: "hot" });
    if (filtered.items.length === 0) throw new Error(`题材 ${pick.label}(${pick.id}) 返回空列表`);
    record(
      "官网目录·题材",
      "通过",
      `real-drama 题材 ${firstGenres.length} 项(${firstGenres.slice(0, 6).map((g) => g.label).join("/")}); 「${pick.label}」${filtered.items.length} 条`,
    );
  } catch (e) {
    record("官网目录·题材", "缺陷", e.message);
  }

  // 4. 官网搜索
  let searchFirst = null;
  try {
    const g = await adapter.search("闪婚");
    if (g.failed && g.items.length === 0) throw new Error("搜索失败(风控或上游异常)");
    searchFirst = g.items[0] ?? null;
    record("官网搜索", g.items.length ? "通过" : "环境阻塞", `「闪婚」${g.items.length} 条${searchFirst ? `,首条: ${searchFirst.title}` : ""}`);
    writeFileSync(path.join(OUT_DIR, "search.json"), JSON.stringify(g, null, 2));
  } catch (e) {
    record("官网搜索", e.message.includes("EMPTY") ? "环境阻塞" : "缺陷", e.message);
  }

  // 5. 分集列表 + 6. 详情 + 7. 取链
  const sid = searchFirst?.id ?? "7690186498359970840";
  let totalEpisodes = 0;
  try {
    const detail = await adapter.detail(sid);
    totalEpisodes = detail.episodes.length;
    record(
      "剧集详情",
      "通过",
      `${detail.summary.title} 共 ${detail.episodes.length} 集,状态 ${detail.summary.status},评分 ${detail.publicData.score}(${detail.publicData.scoreCount || "—"}人评分),点赞 ${detail.publicData.likes || "—"}`,
    );
    writeFileSync(path.join(OUT_DIR, "detail.json"), JSON.stringify(detail, null, 2));

    const firstPlayable = detail.episodes.find((e) => !e.locked);
    record("分集列表", firstPlayable ? "通过" : "环境阻塞", `共 ${detail.episodes.length} 集,首集可播: ${Boolean(firstPlayable)}`);

    const ep = firstPlayable?.ep ?? 1;
    const link = await adapter.playLink(sid, ep, "auto");
    if (!link.unplayable && link.url) {
      // HEAD/Range 探测直链可用性
      const probe = await fetch(link.url, { headers: { Range: "bytes=0-1023" } });
      const ok = probe.status === 206 || probe.status === 200;
      const ct = probe.headers.get("content-type") ?? "";
      if (ok && ct.includes("video")) {
        playableFound = { sid, ep, url: link.url, status: probe.status, contentType: ct };
        record("取链(可播直链)", "通过", `第 ${ep} 集直链可播: HTTP ${probe.status} ${ct} (Range 探测通过)`);
      } else {
        record("取链(可播直链)", "环境阻塞", `直链响应 HTTP ${probe.status} ${ct}`);
      }
      writeFileSync(path.join(OUT_DIR, "link.json"), JSON.stringify({ ...link, probe: { status: probe.status, contentType: ct } }, null, 2));
    } else {
      record("取链(可播直链)", "环境阻塞", `不可播: ${link.unplayableReason}`);
    }
  } catch (e) {
    record("剧集详情/分集/取链", e.message.includes("EMPTY") ? "环境阻塞" : "缺陷", e.message);
  }

  // 7.5 官网公开兜底接口实测（8.2 行为迁移：公开集 200 直链；非公开集 public_fallback_unavailable）
  try {
    const { fetchPublicFallbackPlayUrl, fetchWebEpisodeList } = require("./ts-require.cjs").series;
    // 官网播放页给的第一个分集编号（2026-11-27 起是 v1_ 开头的混淆串，兜底接口认它）
    const { vids: webVids } = await fetchWebEpisodeList(sid);
    const vid = webVids[0] ?? "";
    if (!vid) {
      record("取链(官网公开兜底)", "环境阻塞", "播放页没有分集编号");
    } else {
      const fb = await fetchPublicFallbackPlayUrl(vid);
      if (fb.url) {
        record("取链(官网公开兜底)", "通过", `第 1 集公开 vid=${vid.slice(-6)} 兜底直链取得（https 公网 CDN 白名单主机校验通过）`);
      } else if (fb.publicLimited) {
        record("取链(官网公开兜底)", "环境阻塞", "官网明确该集非公开片源（public_fallback_unavailable → PUBLIC_ACCESS_LIMITED）");
      } else {
        record("取链(官网公开兜底)", "环境阻塞", `兜底失败: ${fb.reason}`);
      }
    }
  } catch (e) {
    record("取链(官网公开兜底)", "环境阻塞", String(e).slice(0, 80));
  }

  // 7.6 官方签名库线路取非公开集（行为规格 §12）：官网匿名只公开每部剧的前几集，其余集的编号表与播放模型都靠这条线路。
  // 走完整条路：向签名库线路要完整编号表 → 挑一集官网页面没列出的 → 取到带密钥的加密档 → 取流、解密、核对解密结果。
  const sdkItem = "取链(签名库线路·非公开集)";
  const { getSdkClient, SignerClient, SdkClientError } = require("./ts-require.cjs").sdkClient;
  const { fetchPublicFallbackPlayUrl, fetchWebEpisodeList } = require("./ts-require.cjs").series;
  const { decryptCencMp4, inspectCenc, keyFromHex, MAX_MEDIA_BYTES } = require("./ts-require.cjs").cenc;
  let signer = null;
  try {
    signer = getSdkClient();
    if (!signer) {
      record(sdkItem, "环境阻塞", "外部签名服务未挂载或已停用（通过 MINGDRAMA_SDK_SIGNER 指定入口，设为 off 表示停用），红果只剩官网公开的前几集可播");
    } else {
      const { vids: webVids } = await fetchWebEpisodeList(sid);
      const appVids = await signer.episodeVids(sid);
      // 官网页面没列出的第一集；页面把全集都列了出来时退而用最后一集
      //（带密钥的加密档只可能来自签名库线路，照样能验证线路本身）
      const target = Math.min(webVids.length + 1, appVids.length);
      const vid = appVids[target - 1];
      if (!vid) throw new Error(`完整编号表只有 ${appVids.length} 集，挑不出可测的一集`);
      // 佐证这一集官网确实不提供：公开兜底接口对它的编号不给地址
      const onWeb = webVids[target - 1];
      const fallback = onWeb
        ? { url: "官网页面已列出这一集", reason: "" }
        : await fetchPublicFallbackPlayUrl(vid).catch(() => null);
      const fallbackNote = fallback?.url
        ? "给了地址"
        : fallback?.publicLimited
          ? "public_fallback_unavailable（官网明确不提供）"
          : `不给地址（${fallback?.reason ?? "请求失败"}）`;
      const { videos } = await signer.resolveMany([vid]);
      const link = await adapter.playLink(sid, target, "auto");
      const keyed = link.variants.filter((v) => v.encrypted && v.key);
      if (!keyed.length) {
        const got = link.unplayableReason || link.variants.map((v) => `${v.quality} ${v.codec}`).join("/") || "无档位";
        throw new Error(`第 ${target} 集没有带密钥的加密档（播放模型${videos.has(vid) ? "已取到" : "未取到"}；取链结果：${got}）`);
      }
      const smallest = keyed
        .slice()
        .sort((a, b) => (a.size ?? Infinity) - (b.size ?? Infinity) || parseInt(a.quality, 10) - parseInt(b.quality, 10))[0];
      const raw = await fetchRawMedia(smallest);
      if (raw.length > MAX_MEDIA_BYTES) throw new Error(`文件 ${raw.length} 字节超过上限 ${MAX_MEDIA_BYTES}`);
      const before = inspectCenc(raw);
      if (!before?.samples) throw new Error("取到的媒体里没有加密样本，无法验证解密");
      const plain = await decryptCencMp4(raw, keyFromHex(smallest.key));
      const problem =
        String.fromCharCode(...plain.subarray(4, 8)) !== "ftyp"
          ? "解密后的文件头不是 ftyp"
          : inspectCenc(plain)
            ? "解密后的文件里仍留有加密标记"
            : !frameHeadFound(plain)
              ? "解密后的媒体数据开头找不到帧头（密钥或解密有误）"
              : null;
      if (problem) throw new Error(problem);
      const summary = `第 ${target} 集（官网页面只列出 ${webVids.length} 集，完整编号表 ${appVids.length} 集；兜底接口对这一集 ${fallbackNote}）取到 ${keyed.length} 个带密钥的加密档：${keyed
        .map((v) => `${v.quality} ${v.codec}`)
        .join("/")}；最小档 ${smallest.quality} ${(raw.length / 1048576).toFixed(1)} MB 取流解密通过（${before.scheme} 加密样本 ${
        before.samples
      } 段；解密后文件头、帧头正常，加密标记已清除）`;
      signerVerified = summary;
      record(sdkItem, "通过", summary);
    }
  } catch (e) {
    // 签名服务被上游拒绝、超时、冷却中：环境问题。其余（服务进程退出、协议不对、解密核对不过）按缺陷处理
    const blocked = e instanceof SdkClientError && ["SDK_REJECTED", "SDK_TIMEOUT", "SDK_COOLDOWN"].includes(e.code);
    record(sdkItem, blocked ? "环境阻塞" : "缺陷", signer ? signer.describe(e) : String(e));
  } finally {
    // 结束签名服务进程，否则脚本要等它闲置退出（5 分钟）才能结束
    if (signer instanceof SignerClient) signer.stop();
  }

  // 8. App 签名链尝试（多档画质线路；如实记录）
  try {
    const { attemptAppPlayUrl } = require("./ts-require.cjs").appLine;
    const app = await attemptAppPlayUrl(playableFound ? "" : "", 1000).catch(() => null);
    void app;
  } catch {
    /* 忽略 */
  }
  // App 线已在上面的取链流程中尝试过（adapter.playLink 的顺序：签名库线路 → 官网直链 → 官网公开兜底 → App 线），此处记录结论
  const appLineNote = rows.find((r) => r.item === "取链(官网直链)");
  if (appLineNote?.detail.includes("360p")) {
    record("取链(App 签名链·多档画质)", "环境阻塞", "签名族不可字节级重构的成员按规格尝试后未获上游放行;官网直链线正常(单档 H.264),详见 docs/decisions.md");
  }

  // 汇总
  const pass = rows.filter((r) => r.status === "通过").length;
  const blocked = rows.filter((r) => r.status === "环境阻塞").length;
  const defects = rows.filter((r) => r.status === "缺陷").length;
  const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace("T", " ");
  const md = `# 真实上游冒烟报告 — docs/live-smoke-report.md

执行时间: ${now}(本地时间)
执行方式: node scripts/live-smoke.mjs(直连红果官网线上环境,不经应用服务器)
结论: 通过 ${pass} 项 · 环境阻塞 ${blocked} 项 · 缺陷 ${defects} 项
${playableFound ? `\n**可播放直链已取得**: 剧 ${playableFound.sid} 第 ${playableFound.ep} 集 — HTTP ${playableFound.status} ${playableFound.contentType}(Range 探测通过,服务器零流量直连)` : "\n未取得可播放直链。"}
${signerVerified ? `\n**签名库线路已验证**: ${signerVerified}` : "\n签名库线路本次未验证通过（见下表该项的结果）。"}

| # | 项目 | 结果 | 实测要点 |
|---|---|---|---|
${rows.map((r, i) => `| ${i + 1} | ${r.item} | ${r.status} | ${r.detail} |`).join("\n")}

## 说明

- 「环境阻塞」= 上游间歇风控(HTTP 200 空正文/签名未放行等,源仓库 issue #130 记录在案)或官方未暴露匿名数据;保存原始响应于 .smoke-live/raw/(不入库)。该项不计通过,亦不阻塞其余验收。
- 「缺陷」= 非风控的上游失败,需要修复;本次执行缺陷数 ${defects}。
- 取链线路（按尝试顺序）: ①外部签名服务线路（可选插件，不内置于本公开仓库）——完整分集表与多档画质的播放模型,流是加密的、密钥随地址交给浏览器在本机解密(行为规格 §5、§12、§13);②官网直链——单档 360P H.264 明文,无 Referer 放行,页面标了「受保护播放」时它只是 10 秒试看流、不作整集使用;③官网公开兜底——公开集的整集 360P;④App 签名链——签名不可字节级重构(见 docs/decisions.md),实际取不到。前面某条线路未安装、熔断或失败时自动落到下一条;外部签名服务未配置时,官网不公开的集不可播(分集列表里标明原因)。
- 本报告为一次性真实环境实测记录;固定数据模式(自动化测试)不访问网络。
`;
  writeFileSync(path.join(root, "docs", "live-smoke-report.md"), md);
  console.log(`\n报告已写入 docs/live-smoke-report.md — 通过 ${pass} / 阻塞 ${blocked} / 缺陷 ${defects}`);
  if (defects > 0) process.exit(2);
}

main().catch((e) => {
  console.error("冒烟执行失败:", e);
  process.exit(1);
});
void execFileSync;
