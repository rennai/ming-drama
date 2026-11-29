// 抽查红果 App 取链接口：统计各编码档覆盖率（H.264 / HEVC / ByteVC2）与加密情况。
// 背景：docs/decisions.md #21 —— WASM 软解只兜 HEVC，ByteVC2 覆盖率决定“个别集无法播放”的影响面。
//
// 用法（需先在源仓库可被 require 的地方有 axios，2026-11-21 验证时装在 /tmp/hg-deps）：
//   NODE_PATH=<axios 所在 node_modules> node scripts/check-codec-coverage.cjs
//
// 注意：
// - 依赖桌面版源仓库 /Users/pangbin/workspace/opensource/hongguo-drama 的取链模块（只读）。
// - App 播放接口对出口 IP 有间歇风控：HTTP 200 空响应（源仓库 issue #130 记录在案）。
//   2026-11-21 首轮验证即撞上，全部空响应；待风控解除后重跑本脚本补实测数据。
//   匿名设备注册每次取链一次，勿高频连跑，否则可能加剧风控。
// - 只取元数据，不下载视频本体。

const SOURCE_REPO = '/Users/pangbin/workspace/opensource/hongguo-drama';
const NATIVE = SOURCE_REPO + '/src/native/';
const { browseList } = require(NATIVE + 'catalog.js');
const { fetchEpisodeListFromWeb } = require(NATIVE + 'hongguo.js');
const { fetchAppPlayUrl } = require(NATIVE + 'app-source.js');

const categories = ['hot-drama', 'hot-comic-drama', 'hot-ai-drama'];
const PER_CATEGORY = 3; // 每类抽查剧数
const sleep = ms => new Promise(r => setTimeout(r, ms));

function summarize(label, result) {
  const variants = result?.variants || [];
  const codecs = {};
  for (const v of variants) codecs[v.codec] = (codecs[v.codec] || 0) + 1;
  const tier = [...new Set(variants.map(v => `${v.width}x${v.height}`))].join('/');
  return { label, codecs, tier, encrypted: variants.some(v => v.contentKey) ? '是' : '否' };
}

(async () => {
  const rows = [];
  for (const category of categories) {
    let list;
    try {
      const page = await browseList({ category, page: 1 });
      list = (page?.results || []).slice(0, PER_CATEGORY);
      if (!list.length) { console.log(`[${category}] 目录返回结构异常，keys=${Object.keys(page)}`); continue; }
    } catch (e) { console.log(`[${category}] 目录获取失败: ${e.message}`); continue; }
    for (const item of list) {
      let episodes;
      try { episodes = (await fetchEpisodeListFromWeb(item.series_id)).episodes || []; }
      catch (e) { console.log(`[${item.series_title}] 分集列表失败: ${e.message}`); continue; }
      if (!episodes.length) continue;
      // 抽第 1 集与最后一集（ByteVC2 独占案例集中在首集，见源仓库 docs/bytevc2-playback.md）
      for (const ep of [episodes[0], episodes[episodes.length - 1]]) {
        const label = `${category}/${item.series_title.slice(0, 12)}/第${ep.vid_index ?? '?'}集`;
        try {
          const auto = await fetchAppPlayUrl(ep.vid, { quality: 'auto' });
          rows.push(summarize(label, auto));
        } catch (e) {
          rows.push({ label, codecs: { error: e.message.slice(0, 60) }, tier: '-', encrypted: '-' });
        }
        await sleep(1500);
      }
    }
  }

  console.table(rows);
  const ok = rows.filter(r => r.tier !== '-');
  const count = ok.length || 1;
  const pct = n => `${n} (${Math.round(n / count * 100)}%)`;
  console.log('\n=== 覆盖率汇总（auto 档，共 %d 集成功） ===', ok.length);
  console.log('含 H.264 档:', pct(ok.filter(r => r.codecs.h264).length));
  console.log('含 HEVC 档:', pct(ok.filter(r => r.codecs.hevc).length));
  console.log('含 ByteVC2 档:', pct(ok.filter(r => r.codecs.bytevc2).length));
  console.log('仅 HEVC 无 H.264:', pct(ok.filter(r => r.codecs.hevc && !r.codecs.h264).length));
  console.log('仅 ByteVC2 可用:', pct(ok.filter(r => !r.codecs.h264 && !r.codecs.hevc && r.codecs.bytevc2).length));
  console.log('加密流:', pct(ok.filter(r => r.encrypted === '是').length));
})().catch(e => { console.error('FATAL', e); process.exit(1); });
