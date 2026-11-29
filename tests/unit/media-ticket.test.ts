import { describe, expect, it } from "vitest";

// media-ticket 依赖 env（authSecret）；测试环境用固定数据模式默认密钥
process.env.MINGDRAMA_FIXED_DATA = "1";

import { createTicket, verifyTicket, TICKET_TTL_SEC } from "@/lib/media-ticket";

describe("媒体直链票据（migration.md §14 要点 4）", () => {
  it("签发并验证有效票据", () => {
    const t = createTicket({ url: "https://cdn.example.com/a.mp4", userId: "u1", kind: "play" });
    const v = verifyTicket(t, { userId: "u1" });
    expect(v.ok).toBe(true);
    expect(v.payload?.url).toBe("https://cdn.example.com/a.mp4");
  });

  it("篡改票据被拒", () => {
    const t = createTicket({ url: "https://cdn.example.com/a.mp4", userId: "u1", kind: "play" });
    const parts = t.split(".");
    const body = Buffer.from(parts[0]!, "base64url").toString("utf8");
    const tamperedBody = body.replace("a.mp4", "b.mp4");
    const tampered = `${Buffer.from(tamperedBody).toString("base64url")}.${parts[1]}`;
    const v = verifyTicket(tampered, { userId: "u1" });
    expect(v.ok).toBe(false);
    expect(v.reason).toBe("signature");
  });

  it("他人票据被拒（user mismatch）", () => {
    const t = createTicket({ url: "https://cdn.example.com/a.mp4", userId: "u1", kind: "play" });
    const v = verifyTicket(t, { userId: "attacker" });
    expect(v.ok).toBe(false);
    expect(v.reason).toBe("user_mismatch");
  });

  it("URL 不匹配被拒", () => {
    const t = createTicket({ url: "https://cdn.example.com/a.mp4", userId: "u1", kind: "play" });
    const v = verifyTicket(t, { userId: "u1", url: "https://cdn.example.com/other.mp4" });
    expect(v.ok).toBe(false);
    expect(v.reason).toBe("url_mismatch");
  });

  it("过期票据被拒", () => {
    const t = createTicket({ url: "https://cdn.example.com/a.mp4", userId: "u1", kind: "play", ttlSec: -10 });
    const v = verifyTicket(t, { userId: "u1" });
    expect(v.ok).toBe(false);
    expect(v.reason).toBe("expired");
  });

  it("格式非法被拒", () => {
    expect(verifyTicket("garbage", { userId: "u1" }).ok).toBe(false);
    expect(verifyTicket("", { userId: "u1" }).ok).toBe(false);
  });

  it("默认有效期 2 小时", () => {
    expect(TICKET_TTL_SEC).toBe(2 * 60 * 60);
  });
});
