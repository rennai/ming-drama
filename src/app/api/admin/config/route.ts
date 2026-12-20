import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, withAuth } from "@/lib/api";
import { setConfig, getConfigSnapshot } from "@/lib/config";
import { invalidateAdapters } from "@/lib/source";
import { getSdkSignerStatus } from "@/lib/source/hongguo/sdk-client";

/**
 * 系统配置（design.md §5.11，仅超管）：内置来源开关、注册策略、热词、默认清晰度、
 * 兜底域名白名单。
 */
export const GET = withAuth(
  async () => NextResponse.json({ ...getConfigSnapshot(), sdkSigner: getSdkSignerStatus() }),
  { admin: true },
);

const putSchema = z.object({
  builtin_sources: z
    .object({ xifan: z.boolean(), hema: z.boolean(), overseas: z.boolean() })
    .partial()
    .optional(),
  open_registration: z.boolean().optional(),
  invite_code_required: z.boolean().optional(),
  hotwords: z.array(z.string().max(30)).max(20).optional(),
  default_quality: z.enum(["auto", "1080P", "720P"]).optional(),
  proxy_domains: z.array(z.string().max(120)).max(20).optional(),
});

export const PUT = withAuth(
  async ({ req }) => {
    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return jsonError("BAD_JSON", "请求体不是合法 JSON", 400);
    }
    const parsed = putSchema.safeParse(raw);
    if (!parsed.success) return jsonError("INVALID_PARAMS", "参数不合法", 400);
    const current = getConfigSnapshot();
    const updates = parsed.data;
    if (updates.builtin_sources) {
      setConfig("builtin_sources", { ...current.builtinSources, ...updates.builtin_sources });
      invalidateAdapters();
    }
    if (updates.open_registration !== undefined) setConfig("open_registration", updates.open_registration);
    if (updates.invite_code_required !== undefined)
      setConfig("invite_code_required", updates.invite_code_required);
    if (updates.hotwords) setConfig("hotwords", updates.hotwords);
    if (updates.default_quality) setConfig("default_quality", updates.default_quality);
    if (updates.proxy_domains) setConfig("proxy_domains", updates.proxy_domains);
    return NextResponse.json({ ...getConfigSnapshot(), sdkSigner: getSdkSignerStatus() });
  },
  { admin: true },
);
