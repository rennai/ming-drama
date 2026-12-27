import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, withAuth } from "@/lib/api";
import { getAdapterFromQuery, isFixedMode } from "@/lib/source";
import { shapePlayLink } from "@/lib/play-link";
import { assertPublicHttpUrl } from "@/lib/media-guard";
import { createTicket } from "@/lib/media-ticket";

const bodySchema = z.object({
  ep: z.coerce.number().int().min(1),
  quality: z.string().default("auto"),
  refresh: z.boolean().optional().default(false),
  nativeHevc: z.boolean().optional(),
});

/**
 * 取链：返回 CDN 直链（design.md 硬约束 2——服务器零视频流量的取链发链端）。
 *  - 媒体地址经公网校验（拒绝内网/回环/链路本地）；
 *  - 返回的直链附 HMAC 票据（绑定用户与 URL），供兜底代理接口校验；
 *  - 加密流带内容密钥一起返回，由浏览器取流、在本机解密（行为规格 §13.5）；没有密钥的加密流与 ByteVC2 不返回可播地址；
 *  - 来源按 ?source= 选（不带=首个来源）。
 */
export const POST = withAuth<{ id: string }>(async ({ req, params, session }) => {
  const parsed = await (async () => {
    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return null;
    }
    return bodySchema.safeParse(raw);
  })();
  if (!parsed || !parsed.success) return jsonError("INVALID_PARAMS", "参数不合法", 400);
  const { ep, quality, refresh, nativeHevc } = parsed.data;

  const adapter = getAdapterFromQuery(req.nextUrl.searchParams);
  if (!adapter) return jsonError("NO_SOURCE", "没有可用来源", 503);

  const started = performance.now();
  const metrics: string[] = [];
  async function measure<T>(stage: string, run: () => Promise<T>) {
    const start = performance.now();
    try {
      return await run();
    } finally {
      metrics.push(`${stage};dur=${(performance.now() - start).toFixed(1)}`);
    }
  }
  const finish = (response: NextResponse) => {
    const total = performance.now() - started;
    metrics.push(`total;dur=${total.toFixed(1)}`);
    const timing = metrics.join(", ");
    response.headers.set("Server-Timing", timing);
    if (total >= 4000) console.info("[play-link] slow", timing);
    return response;
  };

  let link;
  try {
    link = await measure("source", () =>
      adapter.playLink(params.id, ep, quality, session.user.id, { refresh, measure }),
    );
  } catch (e) {
    return finish(jsonError("LINK_FAILED", e instanceof Error ? e.message : "取链失败", 502));
  }
  const shaped = shapePlayLink(link, quality, { nativeHevc });
  if (!shaped.ok) {
    return finish(NextResponse.json({ unplayable: true, reason: shaped.reason }));
  }
  const { body } = shaped;
  // 固定数据模式指向本地测试视频（相对路径），跳过公网校验；真实模式必须过校验
  if (!isFixedMode()) {
    const guardStart = performance.now();
    const guard = await assertPublicHttpUrl(body.url);
    if (!guard.ok) {
      metrics.push(`guard;dur=${(performance.now() - guardStart).toFixed(1)}`);
      return finish(jsonError("URL_REJECTED", `媒体地址校验未通过：${guard.reason}`, 502));
    }
    if (body.backupUrl && !(await assertPublicHttpUrl(body.backupUrl)).ok) {
      delete body.backupUrl;
    }
    const cleanVariants = [];
    for (const v of body.variants) {
      if (!(await assertPublicHttpUrl(v.url)).ok) continue;
      if (v.backupUrl && !(await assertPublicHttpUrl(v.backupUrl)).ok) {
        const { backupUrl: _drop, ...rest } = v;
        cleanVariants.push(rest);
      } else {
        cleanVariants.push(v);
      }
    }
    body.variants = cleanVariants;
    metrics.push(`guard;dur=${(performance.now() - guardStart).toFixed(1)}`);
  }

  return finish(NextResponse.json({
    ...body,
    ticket: createTicket({ url: body.url, userId: session.user.id, kind: "play" }),
  }));
});
