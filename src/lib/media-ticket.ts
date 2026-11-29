import { createHmac, timingSafeEqual } from "node:crypto";
import { getEnv } from "./env";

/**
 * 媒体直链票据（migration.md §14 要点 4）：
 *  - 取链接口返回 CDN 直链 + 一张 HMAC 票据，绑定「登录用户 + 媒体 URL + 过期时间」；
 *  - 唯一允许转发媒体字节的接口 /api/media/proxy 必须校验票据；
 *  - 篡改票据、他人票据（用户不匹配）、过期票据一律拒绝。
 * 服务器对媒体字节默认零转发（CDN 直连）；proxy 仅对确有 Referer 校验的少数域名兜底。
 */

export interface MediaTicketPayload {
  url: string;
  userId: string;
  /** 允许的最早/最晚时间（秒） */
  exp: number;
  kind: "play" | "download" | "proxy";
}

function key(): string {
  return `mingdrama-media:${getEnv().authSecret}`;
}

function sign(data: string): string {
  return createHmac("sha256", key()).update(data).digest("base64url");
}

/** 有效期默认 2 小时（CDN 签名链一般 1–2 小时过期，取链应重新调接口拿新链） */
export const TICKET_TTL_SEC = 2 * 60 * 60;

export function createTicket(
  payload: Omit<MediaTicketPayload, "exp"> & { ttlSec?: number },
): string {
  const exp =
    Math.floor(Date.now() / 1000) + (payload.ttlSec ?? TICKET_TTL_SEC);
  const body = JSON.stringify({ ...payload, exp });
  const mac = sign(body);
  return `${Buffer.from(body).toString("base64url")}.${mac}`;
}

export interface TicketVerifyResult {
  ok: boolean;
  reason?: "format" | "signature" | "expired" | "user_mismatch" | "url_mismatch";
  payload?: MediaTicketPayload;
}

export function verifyTicket(
  ticket: string,
  expect: { userId: string; url?: string },
): TicketVerifyResult {
  const dot = ticket.indexOf(".");
  if (dot <= 0) return { ok: false, reason: "format" };
  const bodyB64 = ticket.slice(0, dot);
  const mac = ticket.slice(dot + 1);
  let body: string;
  try {
    body = Buffer.from(bodyB64, "base64url").toString("utf8");
  } catch {
    return { ok: false, reason: "format" };
  }
  const expected = sign(body);
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "signature" };
  }
  let payload: MediaTicketPayload;
  try {
    payload = JSON.parse(body) as MediaTicketPayload;
  } catch {
    return { ok: false, reason: "format" };
  }
  if (payload.exp < Math.floor(Date.now() / 1000)) {
    return { ok: false, reason: "expired" };
  }
  if (payload.userId !== expect.userId) {
    return { ok: false, reason: "user_mismatch" };
  }
  if (expect.url !== undefined && payload.url !== expect.url) {
    return { ok: false, reason: "url_mismatch" };
  }
  return { ok: true, payload };
}
