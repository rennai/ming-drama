/**
 * Next.js instrumentation：服务进程启动时执行一次（Node runtime）。
 * 负责建库建表 + 初始化固定超管 + 默认配置。
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { bootstrapOnce } = await import("./lib/bootstrap");
  const { getEnv } = await import("./lib/env");
  const res = await bootstrapOnce();
  console.log(
    `[mingdrama] dataDir=${getEnv().dataDir} admin=${res.adminUsername} created=${res.adminCreated}`,
  );
  if (res.adminCreated) {
    console.log(`[mingdrama] 已初始化超级管理员：${res.adminUsername}`);
  }
}
