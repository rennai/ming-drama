import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, withAuth } from "@/lib/api";
import { getAdapterFromQuery, isFixedMode } from "@/lib/source";
import { assertPublicHttpUrl } from "@/lib/media-guard";
import { createTicket } from "@/lib/media-ticket";
import { getDb, getSqlite } from "@/lib/db/client";
import { downloadHistory, playerPrefs } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { renderFileName } from "@/lib/filename";

const bodySchema = z.object({
  eps: z.array(z.coerce.number().int().min(1)).min(1).max(200),
  quality: z.string().default("auto"),
  seriesTitle: z.string().default(""),
});

/**
 * 下载取链：服务端按模板生成文件名并记录下载历史（design.md §5.9）。
 * 返回的 URL 由浏览器逐集直连下载（服务器零视频流量），票据仅作兜底代理用。
 */
export const POST = withAuth<{ id: string }>(async ({ req, params, session }) => {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return jsonError("BAD_JSON", "请求体不是合法 JSON", 400);
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return jsonError("INVALID_PARAMS", "参数不合法", 400);
  const { eps, quality, seriesTitle } = parsed.data;

  const adapter = getAdapterFromQuery(req.nextUrl.searchParams);
  if (!adapter) return jsonError("NO_SOURCE", "没有可用来源", 503);

  // 文件命名模板（个人设置；design.md §5.10）
  const prefsRow = getDb()
    .select()
    .from(playerPrefs)
    .where(eq(playerPrefs.userId, session.user.id))
    .all();
  let template = "{剧名}/第{集}集-{标题}";
  if (prefsRow.length) {
    try {
      const p = JSON.parse(prefsRow[0]!.prefs) as { downloadTemplate?: string };
      if (p.downloadTemplate) template = p.downloadTemplate;
    } catch {
      /* 用默认模板 */
    }
  }

  let detail;
  try {
    detail = await adapter.detail(params.id);
  } catch {
    return jsonError("DETAIL_FAILED", "详情获取失败", 502);
  }
  const title = seriesTitle || detail.summary.title;

  const links = await adapter.downloadLinks(
    params.id,
    eps,
    quality,
    eps.map((ep) =>
      renderFileName(template, {
        剧名: title,
        集: String(ep),
        标题: detail.episodes.find((e) => e.ep === ep)?.title ?? `第 ${ep} 集`,
      }),
    ),
  );

  const items = [];
  const historyRows: (typeof downloadHistory.$inferInsert)[] = [];
  const now = Date.now();
  for (const l of links) {
    let finalUrl = l.url;
    let ok = l.ok;
    let reason = l.reason;
    let finalBackupUrl = l.backupUrl;
    if (ok && finalUrl && !isFixedMode()) {
      const guard = await assertPublicHttpUrl(finalUrl);
      if (!guard.ok) {
        ok = false;
        reason = `媒体地址校验未通过：${guard.reason}`;
        finalUrl = "";
        finalBackupUrl = undefined;
      } else if (finalBackupUrl && !(await assertPublicHttpUrl(finalBackupUrl)).ok) {
        finalBackupUrl = undefined;
      }
    }
    historyRows.push({
      userId: session.user.id,
      seriesId: params.id,
      source: adapter.id,
      seriesTitle: title,
      cover: detail.summary.cover,
      ep: l.ep,
      quality,
      fileName: l.fileName,
      status: ok ? "started" : "failed",
      reason: reason ?? null,
      createdAt: now,
    });
    items.push({
      ep: l.ep,
      url: finalUrl,
      fileName: l.fileName,
      ok,
      reason,
      // 加密档把密钥一起交给浏览器，由浏览器解密后再保存（行为规格 §13.5）
      ...(ok && l.encrypted ? { encrypted: true } : {}),
      ...(ok && l.key ? { key: l.key } : {}),
      ...(ok && finalBackupUrl ? { backupUrl: finalBackupUrl } : {}),
      ticket: ok && finalUrl
        ? createTicket({ url: finalUrl, userId: session.user.id, kind: "download" })
        : null,
    });
  }
  const db = getDb();
  const sqlite = getSqlite();
  sqlite.transaction(() => {
    for (const row of historyRows) {
      db.insert(downloadHistory).values(row).run();
    }
    sqlite
      .prepare(
        `DELETE FROM download_history
          WHERE user_id = ?
            AND id NOT IN (
              SELECT id FROM download_history
               WHERE user_id = ?
               ORDER BY created_at DESC, id DESC
               LIMIT 1000
            )`,
      )
      .run(session.user.id, session.user.id);
  })();
  return NextResponse.json({ items });
});
