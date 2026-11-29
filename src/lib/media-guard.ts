import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * 媒体地址公网校验（SSRF 防护；migration.md §0 web-media-guard 行为重写）。
 * 规则：
 *  - 仅允许 http/https；
 *  - 主机不得是 IP 字面量私网段，也不得解析到私网段（DNS Rebinding 防护：解析结果全部校验）；
 *  - 拒绝：loopback、RFC1918、链路本地 169.254/16、CGNAT 100.64/10、TEST-NET/保留/组播/未指定地址、IPv6 本地段；
 *  - 解析失败按拒绝处理（fail closed）。
 */

export type Resolver = (host: string) => Promise<{ address: string }[]>;

export const defaultResolver: Resolver = async (host) => {
  const res = await lookup(host, { all: true, verbatim: true });
  return res.map((r) => ({ address: r.address }));
};

/** 拒绝清单（IPv4/IPv6 网段），返回 true 表示命中私网/保留地址 */
/** Fake-IP 段（198.18.0.0/15）：VPN/TUN 模式下的占位地址 */
export function isFakeIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map((n) => Number(n));
    return a === 198 && b! >= 18 && b! <= 19;
  }
  return false;
}

export function isForbiddenIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const parts = ip.split(".").map((n) => Number(n));
    const [a, b] = [parts[0]!, parts[1] ?? 0];
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // RFC1918
    if (a === 127) return true; // loopback
    if (a === 169 && b === 254) return true; // 链路本地
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 192 && b === 0) return true; // 192.0.0/24、192.0.2/24 TEST-NET-1
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18/15 基准测试（另见 isFakeIp 特例）
    if (a === 198 && b === 51) return true; // 198.51.100/24 TEST-NET-2
    if (a === 203 && b === 0 && parts[2] === 113) return true; // 203.0.113/24 TEST-NET-3
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // 组播 + 保留 + 广播
    return false;
  }
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v === "::" || v === "::1") return true;
    if (v.startsWith("::ffff:127.")) return true; // IPv4 映射 loopback
    if (/^fe[89ab]/.test(v)) return true; // 链路本地 fe80::/10
    if (v.startsWith("fc") || v.startsWith("fd")) return true; // ULA fc00::/7
    if (v.startsWith("ff")) return true; // 组播
    // 仅允许 2000::/3 全局单播（行为规格 §9），并排除 Teredo/6to4/文档段
    const first = parseInt(v.split(":", 1)[0] ?? "", 16);
    if (!(first >= 0x2000 && first <= 0x3fff)) return true;
    if (v.startsWith("2001:db8")) return true; // 文档段 2001:db8::/32
    if (v.startsWith("2002:")) return true; // 6to4 2002::/16
    if (v.startsWith("2001::") || v.startsWith("2001:0:") || v.startsWith("2001:0000"))
      return true; // Teredo 2001::/32
    return false;
  }
  return true; // 非法地址一律拒绝
}

export interface GuardResult {
  ok: boolean;
  reason?: string;
}

export async function assertPublicHttpUrl(
  raw: string,
  opts: { resolver?: Resolver } = {},
): Promise<GuardResult> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "URL 无法解析" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "仅允许 http/https" };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "URL 携带用户凭证" };
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // .local / 纯数字内部名等：先按字面 IP 判断
  if (isIP(host)) {
    if (isForbiddenIp(host)) return { ok: false, reason: "目标是内网或保留地址" };
    return { ok: true };
  }
  // 主机名须含点且不得以本地段后缀结尾（行为规格 §9）
  if (!host.includes(".")) {
    return { ok: false, reason: "主机名不含点" };
  }
  for (const suffix of ["localhost", "local", "internal", "lan", "home"]) {
    if (host === suffix || host.endsWith(`.${suffix}`)) {
      return { ok: false, reason: "目标是内网主机名" };
    }
  }
  const resolver = opts.resolver ?? defaultResolver;
  let addrs: { address: string }[];
  try {
    addrs = await resolver(host);
  } catch {
    return { ok: false, reason: "DNS 解析失败" };
  }
  if (!addrs.length) return { ok: false, reason: "DNS 解析失败" };
  // Fake-IP（198.18/15）处理：VPN/TUN 环境的占位地址，实际可达。
  // 与行为规格 §9 的差异：上游对 Fake-IP 走 DoH 竞速验证后放行，本仓库简化为
  // 「解析全为 Fake-IP 且 https 时直接放行」（真实内网段仍然拒绝）；见 decisions #33。
  const allFake = addrs.every((a) => isFakeIp(a.address));
  if (allFake) {
    if (url.protocol === "https:") return { ok: true };
    return { ok: false, reason: "解析到 Fake-IP 的 http 地址" };
  }
  for (const { address } of addrs) {
    if (isForbiddenIp(address)) {
      return { ok: false, reason: "解析到内网或保留地址" };
    }
  }
  return { ok: true };
}
