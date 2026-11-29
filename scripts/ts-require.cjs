
// 供 live-smoke.mjs(ESM)以 require 加载 TS 取源层（tsx 注册 TypeScript 解释）。
const { register } = require("tsx/cjs/api");
register();
const req = require("node:module").createRequire(__filename);
module.exports = {
  hongguo: req("../src/lib/source/hongguo/index.ts"),
  appLine: req("../src/lib/source/hongguo/app-line.ts"),
  series: req("../src/lib/source/hongguo/series.ts"),
  webBase: req("../src/lib/source/hongguo/web-base.ts"),
  sdkClient: req("../src/lib/source/hongguo/sdk-client.ts"),
  cenc: req("../src/lib/media/cenc.ts"),
};
