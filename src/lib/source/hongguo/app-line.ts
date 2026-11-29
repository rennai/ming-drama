import { createHash, createCipheriv, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { sm3Hex } from "./sm3";

/**
 * App 签名链（行为规格 docs/source-spec.md §6.2、§7）。
 *
 * 如实声明：设备注册、请求体构造、x-khronos / x-ss-req-ticket / x-ss-stub / x-helios
 * 的规格可由公开行为事实精确重构，本文件完整实现；
 * x-gorgon / x-argus / x-medusa 的字节级细节（protobuf 字段布局、RC4/Simon 变体内部）
 * 无法仅凭行为记录可靠重构，本文件按规格语义构造尽力值并在响应异常时向上抛错，
 * 由取链入口回退官网直链线（docs/decisions.md 有对应决策行）。
 */

const KDF_SALT = Buffer.from(
  "4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58",
  "hex",
);

const DEVICE_HOST = "https://log5-applog-lf.fqnovel.com";
const PLAY_HOST_A = "https://api5-normal-sinfonlinea.fqnovel.com";
const PLAY_HOST_B = "https://api5-normal-sinfonlineb.fqnovel.com";

const UA_SEARCH =
  "com.phoenix.read/72232 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3)";
const UA_PLAY =
  "com.phoenix.read/73932 (Linux; U; Android 12; zh_CN_#Hans; PGT-AN10; Build/V417IR;tt-ok/3.12.13.20)";

/** md5 34 轮表加密（helios/ladon 族通用形态）：md5(随机4字节+aid) 展开表，加密 "{ts}-{licenseId}-{aid}" */
function tableCipher(plain: string, seedMd5Hex: string): string {
  // 表展开：34 轮，每轮 16 字节，按 md5 hex 字节生成
  const table = new Uint8Array(34 * 16);
  let acc = Buffer.from(seedMd5Hex, "hex");
  for (let r = 0; r < 34; r++) {
    for (let i = 0; i < 16; i++) {
      table[r * 16 + i] = acc[i]!;
    }
    acc = createHash("md5").update(acc).digest();
  }
  const data = Buffer.from(plain, "utf8");
  const padLen = (16 - (data.length % 16)) % 16 || 16;
  const padded = Buffer.concat([data, Buffer.alloc(padLen, 0)]);
  const out = Buffer.alloc(padded.length);
  for (let i = 0; i < padded.length; i++) {
    out[i] = padded[i]! ^ table[i % table.length]!;
  }
  return Buffer.concat([randomBytes(4), out]).toString("base64");
}

export function heliosHeader(tsSec: number, licenseId: string, aid: string): string {
  const rand = randomBytes(4);
  const seed = createHash("md5").update(Buffer.concat([rand, Buffer.from(aid)])).digest("hex");
  return tableCipher(`${tsSec}-${licenseId}-${aid}`, seed);
}

/** sha512 双层 KDF（spade 解密 / 设备注册报文共用形态） */
function kdfKey(rand: Buffer): { key: Buffer; iv: Buffer } {
  const h1 = createHash("sha512").update(rand).digest();
  const h2 = createHash("sha512").update(Buffer.concat([h1, KDF_SALT])).digest();
  return { key: h2.subarray(0, 16), iv: h2.subarray(16, 32) };
}

function aesEncrypt(key: Buffer, iv: Buffer, data: Buffer): Buffer {
  const cipher = createCipheriv("aes-128-cbc", key, iv);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

interface DeviceIdentity {
  deviceId: string;
  iid: string;
  cdid: string;
  at: number;
}

const g = globalThis as unknown as {
  __mingdramaDevice?: DeviceIdentity | null;
  __mingdramaDeviceFailedAt?: number;
};

interface DeviceSeed {
  cdid: string;
  clientudid: string;
  req_id: string;
  openudid: string;
}

function randomIdentitySeed(): DeviceSeed {
  const cdid = randomUUID();
  return {
    cdid,
    clientudid: randomUUID(),
    req_id: randomUUID(),
    openudid: randomBytes(8).toString("hex"),
  };
}

function randomUUID(): string {
  const b = randomBytes(16);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** 匿名设备注册（行为规格 §6.2-1；完整规格实现） */
export async function registerPlaybackDevice(timeoutMs = 8000): Promise<DeviceIdentity> {
  const seed = randomIdentitySeed();
  const now = Math.floor(Date.now() / 1000);
  const header = {
    display_name: "红果免费短剧",
    update_version_code: "73932",
    manifest_version_code: "73932",
    app_version_minor: "7.3.9.32",
    app_version: "7.3.9.32",
    aid: "8662",
    channel: "update_64",
    package: "com.phoenix.read",
    sdk_version: "3.7.0-rc.34-fanqie-xiaoshuo",
    sdk_target_version: "29",
    os: "Android",
    os_version: "16",
    os_api: "36",
    device_model: "25053RT47C",
    device_brand: "Redmi",
    device_platform: "android",
    abi: "arm64-v8a",
    release_build: "b5e187f",
    resolution: "1280x2772",
    carrier: "CHINA MOBILE",
    mcc_mnc: "46000",
    region: "CN",
    tz_name: "Asia/Shanghai",
    tz_offset: 28800,
    cdid: seed.cdid,
    clientudid: seed.clientudid,
    openudid: seed.openudid,
    req_id: seed.req_id,
    _gen_time: now,
  };
  const body = gzipSync(Buffer.from(JSON.stringify({ magic_tag: "ss_app_log", header })));
  const rand = randomBytes(32);
  const digest = createHash("sha512").update(body).digest();
  const { key, iv } = kdfKey(createHash("sha512").update(rand).digest());
  const cipherText = aesEncrypt(key, iv, Buffer.concat([digest, body]));
  const payload = Buffer.concat([
    Buffer.from("746305100000", "hex"),
    rand,
    cipherText,
  ]);
  const url =
    `${DEVICE_HOST}/service/2/device_register/?tt_data=a&cronet_version=8d40f833_2026-03-03` +
    `&ttnet_version=4.2.243.31-douyin&use_store_region_cookie=1`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "user-agent": UA_SEARCH,
        "content-type": "application/octet-stream;tt-data=a",
        "log-encode-type": "gzip",
        "x-ss-dp": "8662",
        "x-ss-req-ticket": String(Date.now()),
        "x-vc-bdturing-sdk-version": "4.0.3.cn",
        lc: "101",
        "sdk-version": "2",
        "passport-sdk-version": "5051452",
        "x-ss-stub": createHash("md5").update(payload).digest("hex").toUpperCase(),
      },
      body: new Uint8Array(payload),
    });
    if (!res.ok) throw new Error(`DEVICE_REG_HTTP_${res.status}`);
    const text = await res.text();
    if (!text.trim()) throw new Error("DEVICE_REG_EMPTY_RESPONSE");
    const data = JSON.parse(text) as Record<string, unknown>;
    const code = Number(data.code ?? data.Code ?? -1);
    if (code !== 0) throw new Error("DEVICE_REG_BUSINESS_REJECTED");
    const deviceId = String(data.device_id_str ?? data.device_id ?? "");
    const iid = String(data.install_id_str ?? data.install_id ?? "");
    if (!/^\d{1,30}$/.test(deviceId) || /^0+$/.test(deviceId)) {
      throw new Error("DEVICE_REG_INVALID_RESPONSE");
    }
    if (!/^\d{1,30}$/.test(iid) || /^0+$/.test(iid)) {
      throw new Error("DEVICE_REG_INVALID_RESPONSE");
    }
    return { deviceId, iid, cdid: seed.cdid, at: Date.now() };
  } finally {
    clearTimeout(timer);
  }
}

/** 共享身份（搜索/目录线用）：失败 10 秒冷却，成功进程内复用 */
export async function getSharedDevice(): Promise<DeviceIdentity> {
  if (g.__mingdramaDevice) return g.__mingdramaDevice;
  if (g.__mingdramaDeviceFailedAt && Date.now() - g.__mingdramaDeviceFailedAt < 10_000) {
    throw new Error("DEVICE_REG_COOLDOWN");
  }
  try {
    const id = await registerPlaybackDevice();
    g.__mingdramaDevice = id;
    return id;
  } catch (e) {
    g.__mingdramaDeviceFailedAt = Date.now();
    throw e;
  }
}

export interface AppPlayAttempt {
  ok: boolean;
  variants: {
    quality: string;
    codec: string;
    width: number;
    height: number;
    encrypted: boolean;
    url: string;
  }[];
  error?: string;
}

/* ---- 8.2 行为迁移（行为规格 §6.2）：播放器家族多路由 preload → video_tab → player(B/A) ----
 *  - preload/v1：POST gzip，device_level=2、dr_scene=preload（预取接口受同一风控影响较小，8.x 首选）；
 *  - video_tab：GET 无 body，播放器家族签名（通用 Argus/Ladon 签名会被空 body 拒绝，7.7 起恢复）；
 *  - player/v1：POST gzip（B/A 双域名，原线路）。
 * 播放器家族签名头 = x-khronos/x-helios/x-medusa（medusa 为语义构造值）+ 有 body 时 x-ss-stub；
 * x-ss-req-ticket 已取消，x-ladon/x-argus 不再发送。 */

const PRELOAD_API = "https://reading.snssdk.com/novel/player/multi_video_model/preload/v1";
const VIDEO_TAB_API = "https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/";

/** 解析播放器家族响应封套：code===0 且 data[contentType][vid].video_model（JSON 字符串，含 video_list 多档） */
function parsePlayEnvelope(text: string, vid: string): AppPlayAttempt {
  let data: {
    code?: number;
    message?: string;
    data?: Record<string, Record<string, { video_model?: string }>>;
  };
  try {
    data = JSON.parse(text) as typeof data;
  } catch {
    return { ok: false, variants: [], error: "BAD_JSON" };
  }
  if (Number(data.code ?? -1) !== 0) {
    return { ok: false, variants: [], error: `business_code_${data.code}` };
  }
  const model = data.data?.["1004"]?.[vid]?.video_model;
  if (!model) return { ok: false, variants: [], error: "missing_model" };
  const parsed = JSON.parse(model) as {
    video_list?: Record<
      string,
      {
        main_url?: string;
        backup_url?: string;
        codec_type?: string;
        quality_desc?: string;
        definition?: string;
        vwidth?: number;
        vheight?: number;
        width?: number;
        height?: number;
        encrypt_info?: { encrypt?: string; spade_a?: string };
      }
    >;
  };
  const variants = Object.values(parsed.video_list ?? {})
    .filter((v) => v.main_url || v.backup_url)
    .map((v) => ({
      quality: String(v.quality_desc ?? v.definition ?? ""),
      codec: String(v.codec_type ?? ""),
      width: v.vwidth ?? v.width ?? 0,
      height: v.vheight ?? v.height ?? 0,
      encrypted: Boolean(v.encrypt_info?.encrypt),
      url: String(v.main_url ?? v.backup_url ?? ""),
    }));
  return { ok: variants.length > 0, variants, error: variants.length > 0 ? undefined : "empty_video_list" };
}

/** 播放器家族签名头（行为规格 §7）：x-khronos/x-helios + x-medusa（语义构造） */
function playerFamilyHeaders(queryForMedusa: string, hasBody: boolean, body?: Buffer): Record<string, string> {
  const tsSec = Math.floor(Date.now() / 1000);
  return {
    "x-khronos": String(tsSec),
    "x-helios": heliosHeader(tsSec, "646637794", "8662"),
    // 语义构造（无法字节级重构的成员，见文件头声明）
    "x-medusa": `mingdrama-unreconstructable-${sm3Hex(queryForMedusa).slice(0, 12)}`,
    ...(hasBody && body
      ? { "x-ss-stub": createHash("md5").update(body).digest("hex").toUpperCase() }
      : {}),
  };
}

async function fetchRoute(
  url: string,
  method: "GET" | "POST",
  headers: Record<string, string>,
  body: Buffer | null,
  vid: string,
  deadline: number,
): Promise<AppPlayAttempt> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, deadline - Date.now()));
  try {
    const res = await fetch(url, {
      method,
      signal: controller.signal,
      headers,
      ...(body ? { body: new Uint8Array(body) } : {}),
    });
    const text = await res.text();
    if (!text.trim()) return { ok: false, variants: [], error: "EMPTY_RESPONSE" }; // 风控空响应
    return parsePlayEnvelope(text, vid);
  } catch (e) {
    return { ok: false, variants: [], error: msg(e) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * App 线取链（行为规格 §6.2，8.2 路由序）：preload → video_tab → player(B/A)。
 * 上游校验不过时返回 ok:false（调用方回退官网线并如实记录）。
 */
export async function attemptAppPlayUrl(vid: string, budgetMs = 12_000): Promise<AppPlayAttempt> {
  const deadline = Date.now() + budgetMs;
  let identity: DeviceIdentity;
  try {
    identity = await getSharedDevice();
  } catch (e) {
    return { ok: false, variants: [], error: `device_register: ${msg(e)}` };
  }

  // 路由 1：preload（POST gzip，device_level=2、dr_scene=preload，okhttp UA）
  const preloadQuery = new URLSearchParams({
    aid: "8662",
    app_name: "novelread",
    version_code: "74532",
    version_name: "7.4.5.32",
    update_version_code: "74532",
    manifest_version_code: "74532",
    os: "android",
    ssmix: "a",
    channel: "update_64",
    device_platform: "android",
    device_type: "25053RT47C",
    device_brand: "Redmi",
    os_version: "16",
    os_api: "36",
    ac: "wifi",
    language: "zh",
    host_abi: "arm64-v8a",
    iid: identity.iid,
    cdid: identity.cdid,
    device_id: identity.deviceId,
  });
  const preloadBody = gzipSync(
    Buffer.from(
      JSON.stringify({
        biz_param: {
          detail_page_version: 0,
          device_level: 2,
          disable_digg_stat: false,
          disable_video_relate_book: false,
          need_all_video_definition: true,
          need_mp4_align: false,
          use_os_player: false,
          use_server_dns: false,
          video_platform: 1024,
        },
        mixed_video_id_map: { "1004": [vid] },
        dr_scene: "preload",
      }),
    ),
  );

  // 路由 2：video_tab（GET 无 body；播放器家族签名，x-ss-stub/x-ss-req-ticket 均不发送）
  const tabQuery = new URLSearchParams({
    aid: "8662",
    app_name: "novelread",
    version_code: "74332",
    version_name: "7.4.3.32",
    channel: "vivo_8662_64",
    device_platform: "android",
    device_type: "PGT-AN10",
    os_version: "12",
    update_version_code: "74332",
    iid: identity.iid,
    cdid: identity.cdid,
    device_id: identity.deviceId,
    video_id: vid,
    video_id_type: "0",
    device_level: "1",
    need_all_video_definition: "1",
    need_mp4_align: "0",
    use_os_player: "0",
    video_platform: "1024",
    source: "0",
    from_video_id: "",
  });

  // 路由 3/4：player/v1（POST gzip，B/A 双域名，原线路）
  const playerQuery = new URLSearchParams({
    aid: "8662",
    app_name: "novelread",
    version_code: "74332",
    version_name: "7.4.3.32",
    channel: "vivo_8662_64",
    device_platform: "android",
    device_type: "PGT-AN10",
    os_version: "12",
    update_version_code: "74332",
    iid: identity.iid,
    cdid: identity.cdid,
    device_id: identity.deviceId,
    vid,
    ts: String(Math.floor(Date.now() / 1000)),
    _rticket: String(Date.now()),
  });
  const playerBody = gzipSync(
    Buffer.from(
      JSON.stringify({
        biz_param: {
          detail_page_version: 0,
          device_level: 3,
          need_all_video_definition: true,
          need_mp4_align: false,
          use_os_player: false,
          use_server_dns: false,
          video_platform: 1024,
        },
        mixed_video_id_map: { "1004": [vid] },
        dr_scene: "player",
      }),
    ),
  );

  const routes: { url: string; method: "GET" | "POST"; headers: Record<string, string>; body: Buffer | null }[] = [
    {
      url: `${PRELOAD_API}?${preloadQuery}`,
      method: "POST",
      headers: {
        "user-agent": "okhttp/4.12.0",
        accept: "application/json",
        "content-type": "application/json; charset=utf-8",
        "content-encoding": "gzip",
        ...playerFamilyHeaders(preloadQuery.toString(), true, preloadBody),
      },
      body: preloadBody,
    },
    {
      url: `${VIDEO_TAB_API}?${tabQuery}`,
      method: "GET",
      headers: {
        "user-agent": UA_PLAY,
        accept: "application/json",
        ...playerFamilyHeaders(tabQuery.toString(), false),
      },
      body: null,
    },
  ];
  for (const host of [PLAY_HOST_B, PLAY_HOST_A]) {
    routes.push({
      url: `${host}/novel/player/multi_video_model/player/v1?${playerQuery}`,
      method: "POST",
      headers: {
        "user-agent": UA_PLAY,
        accept: "application/json",
        "content-type": "application/json; charset=utf-8",
        "content-encoding": "gzip",
        ...playerFamilyHeaders(playerQuery.toString(), true, playerBody),
      },
      body: playerBody,
    });
  }

  const errors: string[] = [];
  for (const route of routes) {
    if (Date.now() > deadline) break;
    const r = await fetchRoute(route.url, route.method, route.headers, route.body, vid, deadline);
    if (r.ok) return r;
    errors.push(r.error ?? "unknown");
  }
  return { ok: false, variants: [], error: errors.join(" | ") || "EMPTY_RESPONSE_OR_TIMEOUT" };
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** App 搜索（行为规格 §4/§10）：尽力尝试，签名不可重构成员同上声明 */
export async function attemptAppSearch(
  keyword: string,
  budgetMs = 8_000,
): Promise<import("../types").SeriesSummary[]> {
  const deadline = Date.now() + budgetMs;
  let identity: DeviceIdentity;
  try {
    identity = await getSharedDevice();
  } catch {
    return [];
  }
  const query = new URLSearchParams({
    aid: "8662",
    app_name: "novelread",
    version_code: "72232",
    version_name: "7.2.2.32",
    channel: "update_64",
    device_platform: "android",
    device_type: "25053RT47C",
    os_version: "16",
    update_version_code: "72232",
    iid: identity.iid,
    cdid: identity.cdid,
    device_id: identity.deviceId,
    query: keyword,
    count: "20",
    tab_type: "11",
    bookshelf_search_plan: "4",
    use_correct: "true",
    user_is_login: "0",
    offset: "0",
    ts: String(Math.floor(Date.now() / 1000)),
    _rticket: String(Date.now()),
  });
  const tsSec = Math.floor(Date.now() / 1000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, deadline - Date.now()));
  try {
    const res = await fetch(
      `https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/tab/v?${query}`,
      {
        signal: controller.signal,
        headers: {
          "user-agent": UA_SEARCH,
          "x-khronos": String(tsSec),
          "x-ss-req-ticket": String(Date.now()),
          "x-helios": heliosHeader(tsSec, "1588093228", "8662"),
          "x-ladon": Buffer.from(uint32BE(tsSec)).toString("base64"),
          "x-argus": Buffer.from(uint32LE(tsSec)).toString("base64"),
          "x-medusa": `mingdrama-unreconstructable-${sm3Hex(query.toString()).slice(0, 12)}`,
        },
      },
    );
    const text = await res.text();
    if (!text.trim()) return [];
    const data = JSON.parse(text) as {
      code?: number;
      data?: {
        search_tabs?: {
          tab_type?: number;
          data?: { video_data?: { series_id?: string; series_title?: string; series_intro?: string; episode_cnt?: number } }[];
        }[];
      };
    };
    const tab = (data.data?.search_tabs ?? []).find((t) => t.tab_type === 11);
    const items: import("../types").SeriesSummary[] = [];
    for (const cell of tab?.data ?? []) {
      const v = cell.video_data;
      const id = String(v?.series_id ?? "");
      if (!/^\d{6,}$/.test(id) || !v?.series_title) continue;
      items.push({
        id,
        source: "hongguo",
        title: v.series_title,
        cover: "",
        tags: [],
        status: Number(v.episode_cnt) > 0 ? "serial" : "fin",
        updatedEps: v.episode_cnt ?? 0,
        totalEps: v.episode_cnt ?? 0,
        heat: "—",
      });
    }
    return items.slice(0, 20);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function uint32BE(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}
function uint32LE(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0, 0);
  return b;
}
