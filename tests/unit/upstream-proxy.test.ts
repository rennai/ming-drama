import http from "node:http";
import net from "node:net";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readResponseBytesWithLimit, safePublicFetch } from "@/lib/safe-fetch";
import { upstreamFetch } from "@/lib/upstream-proxy";

function startTargetHttpServer(): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/gzip") {
        const gz = gzipSync(Buffer.from(JSON.stringify({ ok: true, via: "proxy" }), "utf8"));
        res.writeHead(200, {
          "content-type": "application/json",
          "content-encoding": "gzip",
          "set-cookie": ["a=1; Path=/", "b=2; Path=/"],
        });
        res.end(gz);
        return;
      }
      if (url.pathname === "/gzip-bomb") {
        // 17MB 全零高压缩比 gzip：压缩后很小，解压触发 maxOutputLength 上限
        const bomb = gzipSync(Buffer.alloc(17 * 1024 * 1024));
        res.writeHead(200, { "content-type": "application/octet-stream", "content-encoding": "gzip" });
        res.end(bomb);
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`target:${req.method}:${url.pathname}`);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as net.AddressInfo;
      resolve({
        port: addr.port,
        close: () =>
          new Promise((r) => {
            server.closeAllConnections?.();
            server.close(() => r());
          }),
      });
    });
  });
}

function startHttpProxy(expectedAuth: string): Promise<{ port: number; hits: number; close: () => Promise<void> }> {
  const state = { port: 0, hits: 0, close: async () => {} };
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      state.hits += 1;
      const got = req.headers["proxy-authorization"] ?? "";
      if (got !== `Basic ${Buffer.from(expectedAuth).toString("base64")}`) {
        res.writeHead(407).end("Proxy Auth Required");
        return;
      }
      const target = new URL(req.url!);
      const upstream = http.request(
        { hostname: target.hostname, port: target.port, path: `${target.pathname}${target.search}`, method: req.method },
        (upRes) => {
          res.writeHead(upRes.statusCode ?? 200, upRes.headers);
          upRes.pipe(res);
        },
      );
      req.pipe(upstream);
    });
    server.listen(0, "127.0.0.1", () => {
      state.port = (server.address() as net.AddressInfo).port;
      state.close = () =>
        new Promise((r) => {
          server.closeAllConnections?.();
          server.close(() => r());
        });
      resolve(state);
    });
  });
}

function startSocks5Proxy(expected: { user: string; pass: string }): Promise<{
  port: number;
  hits: number;
  close: () => Promise<void>;
}> {
  const state = { port: 0, hits: 0, close: async () => {} };
  const sockets = new Set<net.Socket>();
  return new Promise((resolve) => {
    const server = net.createServer((client) => {
      sockets.add(client);
      client.on("close", () => sockets.delete(client));
      let stage = "greet";
      let buf = Buffer.alloc(0);
      const onData = (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        if (stage === "greet") {
          if (buf.length < 2) return;
          const n = buf[1]!;
          if (buf.length < 2 + n) return;
          buf = buf.subarray(2 + n);
          client.write(Buffer.from([0x05, 0x02]));
          stage = "auth";
        }
        if (stage === "auth") {
          if (buf.length < 2) return;
          const uLen = buf[1]!;
          if (buf.length < 3 + uLen) return;
          const pLen = buf[2 + uLen]!;
          if (buf.length < 3 + uLen + pLen) return;
          const u = buf.subarray(2, 2 + uLen).toString("utf8");
          const p = buf.subarray(3 + uLen, 3 + uLen + pLen).toString("utf8");
          buf = buf.subarray(3 + uLen + pLen);
          if (u !== expected.user || p !== expected.pass) {
            client.end(Buffer.from([0x01, 0x01]));
            return;
          }
          client.write(Buffer.from([0x01, 0x00]));
          stage = "req";
        }
        if (stage === "req") {
          if (buf.length < 5) return;
          const hLen = buf[4]!;
          if (buf.length < 7 + hLen) return;
          const host = buf.subarray(5, 5 + hLen).toString("utf8");
          const port = buf.readUInt16BE(5 + hLen);
          buf = buf.subarray(7 + hLen);
          stage = "tunnel";
          state.hits += 1;
          const target = net.connect(port, host, () => {
            sockets.add(target);
            target.on("close", () => sockets.delete(target));
            client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
            client.off("data", onData);
            if (buf.length) target.write(buf);
            target.pipe(client);
            client.pipe(target);
          });
          target.on("error", () => client.destroy());
        }
      };
      client.on("data", onData);
    });
    server.listen(0, "127.0.0.1", () => {
      state.port = (server.address() as net.AddressInfo).port;
      state.close = () =>
        new Promise((r) => {
          for (const s of sockets) s.destroy();
          server.close(() => r());
        });
      resolve(state);
    });
  });
}

describe("upstreamFetch 可选代理出站", () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    delete process.env.MINGDRAMA_UPSTREAM_PROXY;
    vi.unstubAllGlobals();
    while (closers.length) await closers.pop()!();
  });

  it("未配置 MINGDRAMA_UPSTREAM_PROXY 时直接透传原生 fetch", async () => {
    delete process.env.MINGDRAMA_UPSTREAM_PROXY;
    const mockFetch = vi.fn(async () => new Response("direct-ok", { status: 200 }));
    vi.stubGlobal("fetch", mockFetch);

    const res = await upstreamFetch("https://example.com/a");
    expect(await res.text()).toBe("direct-ok");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("配置 HTTP 代理（含鉴权）时经代理出站", async () => {
    const target = await startTargetHttpServer();
    closers.push(target.close);
    const proxy = await startHttpProxy("u1:p1");
    closers.push(proxy.close);

    process.env.MINGDRAMA_UPSTREAM_PROXY = `http://u1:p1@127.0.0.1:${proxy.port}`;
    const res = await upstreamFetch(`http://127.0.0.1:${target.port}/hello`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("target:GET:/hello");
    expect(proxy.hits).toBe(1);
  });

  it("配置 SOCKS5h 代理（含鉴权）时自动解压 gzip 且保留多条 Set-Cookie", async () => {
    const target = await startTargetHttpServer();
    closers.push(target.close);
    const socks = await startSocks5Proxy({ user: "u2", pass: "p2" });
    closers.push(socks.close);

    process.env.MINGDRAMA_UPSTREAM_PROXY = `socks5h://u2:p2@127.0.0.1:${socks.port}`;
    const res = await upstreamFetch(`http://127.0.0.1:${target.port}/gzip`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, via: "proxy" });
    expect(res.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"]);
    expect(socks.hits).toBe(1);
  });

  it("代理通道拒绝解压炸弹（maxOutputLength 超限）", async () => {
    const target = await startTargetHttpServer();
    closers.push(target.close);
    const proxy = await startHttpProxy("u1:p1");
    closers.push(proxy.close);

    process.env.MINGDRAMA_UPSTREAM_PROXY = `http://u1:p1@127.0.0.1:${proxy.port}`;
    await expect(upstreamFetch(`http://127.0.0.1:${target.port}/gzip-bomb`)).rejects.toThrow("WEB_RESPONSE_TOO_LARGE");
  });

  it("redirect: follow 时 302 跳转至内网 127.0.0.1 被 SSRF 校验拦截", async () => {
    const mockFetch = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: "http://127.0.0.1:8080/secret" } }),
    );
    vi.stubGlobal("fetch", mockFetch);
    await expect(upstreamFetch("https://93.184.216.34/start")).rejects.toThrow("WEB_ADDRESS_REJECTED");
    await expect(safePublicFetch("https://93.184.216.34/start")).rejects.toThrow("WEB_ADDRESS_REJECTED");
  });

  it("readResponseBytesWithLimit 流式累计超限时立即取消并报错", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(600));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(readResponseBytesWithLimit(new Response(stream), 1000)).rejects.toThrow("WEB_RESPONSE_TOO_LARGE");
    expect(cancelled).toBe(true);
  });
});