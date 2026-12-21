import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, withAuth } from "@/lib/api";
import { getConfig, setConfig } from "@/lib/config";
import { assertPublicHttpUrl } from "@/lib/media-guard";
import { readResponseBytesWithLimit, safePublicFetch } from "@/lib/safe-fetch";
import { invalidateAdapters } from "@/lib/source";

/** 自定义源（苹果 CMS）增删改/测试/启停（design.md §5.11，仅超管） */
export const POST = withAuth(
  async ({ req }) => {
    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return jsonError("BAD_JSON", "请求体不是合法 JSON", 400);
    }
    const parsed = z
      .object({
        action: z.enum(["add", "update", "remove", "toggle"]),
        id: z.string().max(40).optional(),
        name: z.string().trim().min(1).max(40).optional(),
        api: z.string().trim().url().max(300).optional(),
        enabled: z.boolean().optional(),
      })
      .safeParse(raw);
    if (!parsed.success) return jsonError("INVALID_PARAMS", "参数不合法", 400);
    const d = parsed.data;
    const list = getConfig<{ id: string; name: string; api: string; enabled: boolean }[]>(
      "custom_sources",
      [],
    );
    if (d.action === "add") {
      if (!d.name || !d.api) return jsonError("INVALID_PARAMS", "缺少名称或接口地址", 400);
      const guard = await assertPublicHttpUrl(d.api);
      if (!guard.ok) return jsonError("URL_REJECTED", `接口地址校验未通过：${guard.reason}`, 400);
      const id = `cs${Date.now().toString(36)}`;
      list.push({ id, name: d.name, api: d.api, enabled: true });
    } else {
      const idx = list.findIndex((c) => c.id === d.id);
      if (idx < 0) return jsonError("NOT_FOUND", "自定义源不存在", 404);
      if (d.action === "remove") list.splice(idx, 1);
      if (d.action === "toggle") list[idx]!.enabled = !list[idx]!.enabled;
      if (d.action === "update") {
        if (d.name) list[idx]!.name = d.name;
        if (d.api) {
          const guard = await assertPublicHttpUrl(d.api);
          if (!guard.ok) return jsonError("URL_REJECTED", `接口地址校验未通过：${guard.reason}`, 400);
          list[idx]!.api = d.api;
        }
        if (d.enabled !== undefined) list[idx]!.enabled = d.enabled;
      }
    }
    setConfig("custom_sources", list);
    invalidateAdapters();
    return NextResponse.json({ items: list });
  },
  { admin: true },
);

/** 测试自定义源连通性：?api=… 拉一次 list 接口 */
export const GET = withAuth(
  async ({ req }) => {
    const api = req.nextUrl.searchParams.get("api");
    if (!api) return jsonError("INVALID_PARAMS", "缺少 api", 400);
    const guard = await assertPublicHttpUrl(api);
    if (!guard.ok) return jsonError("URL_REJECTED", guard.reason ?? "校验未通过", 400);
    try {
      const sep = api.includes("?") ? "&" : "?";
      const signal = AbortSignal.timeout(8000);
      const res = await safePublicFetch(`${api}${sep}ac=list&pg=1`, { signal, maxRedirects: 5 });
      if (!res.ok) return NextResponse.json({ ok: false, message: `HTTP ${res.status}` });
      const buf = await readResponseBytesWithLimit(res, 4 * 1024 * 1024, signal);
      const data = JSON.parse(buf.toString("utf8")) as { list?: unknown[] };
      return NextResponse.json({ ok: true, count: data.list?.length ?? 0 });
    } catch (e) {
      return NextResponse.json({
        ok: false,
        message: e instanceof Error ? e.message : "连接失败",
      });
    }
  },
  { admin: true },
);
