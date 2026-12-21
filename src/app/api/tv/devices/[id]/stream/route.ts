import { NextResponse } from "next/server";
import { jsonError, withAuth } from "@/lib/api";
import { getTvCastHub } from "@/lib/tv-cast";

export const dynamic = "force-dynamic";

const HEARTBEAT_MS = 15_000;

/**
 * SSE 实时通道：
 *  - role=tv：向电视端推送指令（command 事件），同时每 15s 心跳续期设备在线态；
 *  - role=remote：向手机遥控端推送电视当前播放态（status 事件）。
 */
export const GET = withAuth<{ id: string }>(async ({ req, params, session }) => {
  const hub = getTvCastHub();
  const userId = session.user.id;
  const deviceId = params.id;
  const sp = req.nextUrl.searchParams;
  const role = sp.get("role") === "remote" ? "remote" : "tv";

  const device = hub.getDevice(userId, deviceId);
  if (!device) {
    return jsonError("DEVICE_NOT_FOUND", "电视设备不在线或不存在", 404);
  }

  const encoder = new TextEncoder();
  let cleanupFn: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let timer: ReturnType<typeof setInterval> | null = null;
      let unsub: (() => void) | null = null;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
        unsub?.();
        unsub = null;
        req.signal.removeEventListener("abort", cleanup);
        try {
          controller.close();
        } catch {
          /* 流已关闭时忽略 */
        }
      };
      cleanupFn = cleanup;

      const sendEvent = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          cleanup();
        }
      };

      const sendPing = () => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          cleanup();
        }
      };

      req.signal.addEventListener("abort", cleanup);

      if (role === "tv") {
        hub.touchDevice(userId, deviceId);
        const afterId = Math.max(0, Number(sp.get("afterId") ?? 0) || 0);
        sendEvent("ready", { deviceId, ts: Date.now() });
        const pending = hub.getCommandsAfter(userId, deviceId, afterId) ?? [];
        for (const cmd of pending) {
          sendEvent("command", cmd);
        }
        unsub = hub.subscribeCommands(userId, deviceId, (cmd) => {
          sendEvent("command", cmd);
        });
        timer = setInterval(() => {
          if (!hub.touchDevice(userId, deviceId)) {
            cleanup();
            return;
          }
          sendPing();
        }, HEARTBEAT_MS);
      } else {
        sendEvent("status", device.status);
        unsub = hub.subscribeStatus(userId, deviceId, (st) => {
          sendEvent("status", st);
        });
        timer = setInterval(() => {
          sendPing();
        }, HEARTBEAT_MS);
      }
    },
    cancel() {
      cleanupFn?.();
    },
  });

  return new NextResponse(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
});
