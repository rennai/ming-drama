import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { authApi } from "@/lib/db/auth";

export const dynamic = "force-dynamic";

/** 管理后台服务端角色守卫：未登录跳登录页，非超管直接回首页（消除客户端闪屏与 403 报错） */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const result = await authApi.getSession({ headers: await headers() });
  if (!result?.user || result.user.banned) {
    redirect("/login?from=%2Fadmin%2Fusers");
  }
  if (result.user.role !== "admin") {
    redirect("/");
  }
  return <>{children}</>;
}
