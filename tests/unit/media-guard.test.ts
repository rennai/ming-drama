import { describe, expect, it, vi } from "vitest";

const { lookupMock } = vi.hoisted(() => ({
  lookupMock: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
}));

vi.mock("node:dns/promises", () => ({
  lookup: lookupMock,
}));

import {
  assertPublicHttpUrl,
  clearDnsCacheForTests,
  expandIpv6,
  isFakeIp,
  isForbiddenIp,
} from "@/lib/media-guard";

const okResolver = () => Promise.resolve([{ address: "93.184.216.34" }]);

describe("媒体地址公网校验（SSRF 防护，行为规格 §9）", () => {
  it("放行公网 https 地址", async () => {
    const r = await assertPublicHttpUrl("https://cdn.example.com/video/360p.mp4", {
      resolver: okResolver,
    });
    expect(r.ok).toBe(true);
  });

  it("拒绝非 http/https 协议", async () => {
    for (const u of ["ftp://a.com/x", "file:///etc/passwd", "javascript:alert(1)"]) {
      const r = await assertPublicHttpUrl(u, { resolver: okResolver });
      expect(r.ok).toBe(false);
    }
  });

  it("拒绝 IP 字面量私网段", async () => {
    for (const u of [
      "http://127.0.0.1/x",
      "http://10.0.0.1/x",
      "http://192.168.1.1/x",
      "http://172.16.0.1/x",
      "http://169.254.169.254/latest/meta-data",
      "http://100.64.0.1/x",
      "http://0.0.0.0/x",
      "http://198.51.100.9/x", // TEST-NET-2
      "http://203.0.113.9/x", // TEST-NET-3
    ]) {
      const r = await assertPublicHttpUrl(u, { resolver: okResolver });
      expect(r.ok).toBe(false);
    }
  });

  it("拒绝 URL 携带用户凭证（userinfo）", async () => {
    const r = await assertPublicHttpUrl("https://user:pass@cdn.example.com/video.mp4", {
      resolver: okResolver,
    });
    expect(r.ok).toBe(false);
  });

  it("IPv6 仅放行 2000::/3 全局单播（排除 Teredo/6to4/文档段）", () => {
    expect(isForbiddenIp("2606:4700::6810:84e5")).toBe(false); // 公网全局单播
    expect(isForbiddenIp("2001:db8::1")).toBe(true); // 文档段
    expect(isForbiddenIp("2001:0db8::1")).toBe(true); // 未压缩文档段
    expect(isForbiddenIp("2001:db80::1")).toBe(false); // 合法公网段，不能误杀
    expect(isForbiddenIp("2001::1")).toBe(true); // Teredo
    expect(isForbiddenIp("2001:00::1")).toBe(true); // 未压缩前导零 Teredo
    expect(isForbiddenIp("2002::1")).toBe(true); // 6to4
    expect(isForbiddenIp("100::1")).toBe(true); // 非 2000::/3
    expect(isForbiddenIp("::ffff:8.8.8.8")).toBe(true); // IPv4 映射非全局单播
    expect(expandIpv6("2001:db8::1")).toEqual([0x2001, 0x0db8, 0, 0, 0, 0, 0, 1]);
  });

  it("默认解析器命中 45 秒 DNS 缓存，失败不缓存", async () => {
    clearDnsCacheForTests();
    lookupMock.mockReset();
    lookupMock.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]);
    expect((await assertPublicHttpUrl("https://cache-hit.example.com/1")).ok).toBe(true);
    expect((await assertPublicHttpUrl("https://cache-hit.example.com/2")).ok).toBe(true);
    expect(lookupMock).toHaveBeenCalledTimes(1);

    lookupMock.mockRejectedValueOnce(new Error("NXDOMAIN"));
    expect((await assertPublicHttpUrl("https://cache-fail.example.com/1")).ok).toBe(false);
    lookupMock.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]);
    expect((await assertPublicHttpUrl("https://cache-fail.example.com/2")).ok).toBe(true);
    expect(lookupMock).toHaveBeenCalledTimes(3);
  });

  it("拒绝解析到内网的域名（DNS rebinding 防护）", async () => {
    const r = await assertPublicHttpUrl("https://evil.example.com/x", {
      resolver: () => Promise.resolve([{ address: "10.1.2.3" }]),
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("内网");
  });

  it("拒绝 localhost 与本地主机名", async () => {
    expect((await assertPublicHttpUrl("http://localhost/x", { resolver: okResolver })).ok).toBe(false);
    expect((await assertPublicHttpUrl("http://svc.internal/x", { resolver: okResolver })).ok).toBe(false);
  });

  it("解析失败按拒绝处理", async () => {
    const r = await assertPublicHttpUrl("https://nx.example.com/x", {
      resolver: () => Promise.reject(new Error("NXDOMAIN")),
    });
    expect(r.ok).toBe(false);
  });

  it("Fake-IP（198.18/15）https 放行、http 拒绝", async () => {
    const fake = () => Promise.resolve([{ address: "198.18.0.236" }]);
    expect((await assertPublicHttpUrl("https://hongguoduanju.com/x", { resolver: fake })).ok).toBe(true);
    expect((await assertPublicHttpUrl("http://hongguoduanju.com/x", { resolver: fake })).ok).toBe(false);
  });

  it("isForbiddenIp 网段清单", () => {
    for (const bad of ["127.0.0.1", "10.0.0.1", "172.16.5.5", "192.168.0.1", "169.254.1.1", "100.64.0.1", "224.0.0.1", "0.0.0.0", "198.18.0.1", "198.51.100.5", "203.0.113.5"]) {
      expect(isForbiddenIp(bad), bad).toBe(true);
    }
    for (const good of ["93.184.216.34", "8.8.8.8", "1.1.1.1"]) {
      expect(isForbiddenIp(good), good).toBe(false);
    }
    expect(isForbiddenIp("::1")).toBe(true);
    expect(isForbiddenIp("fe80::1")).toBe(true);
    expect(isForbiddenIp("fd00::1")).toBe(true);
  });

  it("isFakeIp 只认 198.18/15", () => {
    expect(isFakeIp("198.18.0.236")).toBe(true);
    expect(isFakeIp("198.19.255.255")).toBe(true);
    expect(isFakeIp("198.20.0.1")).toBe(false);
    expect(isFakeIp("8.8.8.8")).toBe(false);
  });
});
