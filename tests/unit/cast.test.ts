import { describe, expect, it, vi } from "vitest";
import type { PlayLinkResponse } from "@/lib/play-link";
import {
  detectCastSupport,
  resolveCastTarget,
  subscribeCastState,
  toAbsoluteMediaUrl,
  triggerNativeCast,
} from "@/lib/media/cast";

function makeLink(overrides: Partial<PlayLinkResponse> = {}): PlayLinkResponse {
  return {
    url: "https://cdn.example.com/v1080.mp4",
    quality: "1080P",
    codec: "h264",
    encrypted: false,
    degraded: false,
    variants: [
      { quality: "1080P", codec: "h264", width: 1080, height: 1920, encrypted: false, url: "https://cdn.example.com/v1080.mp4" },
      { quality: "720P", codec: "h264", width: 720, height: 1280, encrypted: false, url: "https://cdn.example.com/v720.mp4" },
    ],
    ...overrides,
  };
}

describe("toAbsoluteMediaUrl", () => {
  it("keeps http/https URLs unchanged and resolves relative paths against origin", () => {
    expect(toAbsoluteMediaUrl("https://cdn.example.com/a.mp4", "https://app.example.com")).toBe(
      "https://cdn.example.com/a.mp4",
    );
    expect(toAbsoluteMediaUrl("/test-media/sample.mp4", "https://app.example.com")).toBe(
      "https://app.example.com/test-media/sample.mp4",
    );
    expect(toAbsoluteMediaUrl("", "https://app.example.com")).toBe("");
  });
});

describe("detectCastSupport", () => {
  it("detects AirPlay and RemotePlayback capabilities independently", () => {
    expect(detectCastSupport(null)).toEqual({ airplay: false, remotePlayback: false });

    const airplayVideo = { webkitShowPlaybackTargetPicker: () => {} } as unknown as HTMLVideoElement;
    expect(detectCastSupport(airplayVideo)).toEqual({ airplay: true, remotePlayback: false });

    const remoteVideo = { remote: { prompt: async () => {} } } as unknown as HTMLVideoElement;
    expect(detectCastSupport(remoteVideo)).toEqual({ airplay: false, remotePlayback: true });
  });
});

describe("resolveCastTarget", () => {
  it("returns none for null or unplayable link", () => {
    expect(resolveCastTarget(null, false)).toEqual({ kind: "none" });
    expect(resolveCastTarget(makeLink({ unplayable: true }), false)).toEqual({ kind: "none" });
  });

  it("returns direct when plaintext and native playback is used", () => {
    const res = resolveCastTarget(makeLink({ url: "/test-media/ep1.mp4" }), false, "https://md.test");
    expect(res).toEqual({
      kind: "direct",
      url: "https://md.test/test-media/ep1.mp4",
      quality: "1080P",
      codec: "h264",
    });
  });

  it("picks best plaintext h264 fallback when current stream is encrypted", () => {
    const link = makeLink({
      url: "https://cdn.example.com/enc-1080.mp4",
      encrypted: true,
      key: "00112233445566778899aabbccddeeff",
      variants: [
        { quality: "1080P", codec: "h264", width: 1080, height: 1920, encrypted: true, key: "00112233445566778899aabbccddeeff", url: "https://cdn.example.com/enc-1080.mp4" },
        { quality: "720P", codec: "hevc", width: 720, height: 1280, encrypted: false, url: "https://cdn.example.com/plain-720-hevc.mp4" },
        { quality: "720P", codec: "h264", width: 720, height: 1280, encrypted: false, url: "https://cdn.example.com/plain-720-h264.mp4" },
        { quality: "1080P", codec: "bytevc2", width: 1080, height: 1920, encrypted: false, url: "https://cdn.example.com/bytevc2.mp4" },
      ],
    });
    const res = resolveCastTarget(link, false);
    expect(res.kind).toBe("plaintext-fallback");
    if (res.kind === "plaintext-fallback") {
      expect(res.reason).toBe("encrypted");
      expect(res.url).toBe("https://cdn.example.com/plain-720-h264.mp4");
      expect(res.variant.quality).toBe("720P");
      expect(res.variant.codec).toBe("h264");
    }
  });

  it("picks plaintext fallback with soft reason when soft decoder is active", () => {
    const link = makeLink({
      url: "https://cdn.example.com/hevc-1080.mp4",
      codec: "hevc",
      variants: [
        { quality: "1080P", codec: "hevc", width: 1080, height: 1920, encrypted: false, url: "https://cdn.example.com/hevc-1080.mp4" },
        { quality: "720P", codec: "h264", width: 720, height: 1280, encrypted: false, url: "https://cdn.example.com/h264-720.mp4" },
      ],
    });
    const res = resolveCastTarget(link, true);
    expect(res.kind).toBe("plaintext-fallback");
    if (res.kind === "plaintext-fallback") {
      expect(res.reason).toBe("soft");
      expect(res.variant.quality).toBe("1080P");
    }
  });

  it("returns encrypted-only when all non-bytevc2 variants are encrypted", () => {
    const link = makeLink({
      url: "https://cdn.example.com/enc-720.mp4",
      encrypted: true,
      key: "00112233445566778899aabbccddeeff",
      variants: [
        { quality: "720P", codec: "h264", width: 720, height: 1280, encrypted: true, key: "00112233445566778899aabbccddeeff", url: "https://cdn.example.com/enc-720.mp4" },
        { quality: "1080P", codec: "bytevc2", width: 1080, height: 1920, encrypted: false, url: "https://cdn.example.com/bytevc2.mp4" },
      ],
    });
    expect(resolveCastTarget(link, false)).toEqual({ kind: "encrypted-only" });
  });
});

describe("triggerNativeCast & subscribeCastState", () => {
  it("invokes AirPlay picker when supported", async () => {
    const picker = vi.fn();
    const video = { webkitShowPlaybackTargetPicker: picker } as unknown as HTMLVideoElement;
    const res = await triggerNativeCast(video, { airplay: true, remotePlayback: false });
    expect(res).toEqual({ ok: true, method: "airplay" });
    expect(picker).toHaveBeenCalledTimes(1);
  });

  it("maps RemotePlayback errors cleanly", async () => {
    const makeErr = (name: string) => Object.assign(new Error(name), { name });
    const vCancel = { remote: { prompt: vi.fn().mockRejectedValue(makeErr("NotAllowedError")) } } as unknown as HTMLVideoElement;
    const r1 = await triggerNativeCast(vCancel, { airplay: false, remotePlayback: true });
    expect(r1).toMatchObject({ ok: false, cancelled: true });

    const vNotFound = { remote: { prompt: vi.fn().mockRejectedValue(makeErr("NotFoundError")) } } as unknown as HTMLVideoElement;
    const r2 = await triggerNativeCast(vNotFound, { airplay: false, remotePlayback: true });
    expect(r2.ok).toBe(false);
    if (!r2.ok) {
      expect(r2.cancelled).toBeUndefined();
      expect(r2.message).toContain("直链");
    }

    const r3 = await triggerNativeCast({} as HTMLVideoElement, { airplay: false, remotePlayback: false });
    expect(r3.ok).toBe(false);
  });

  it("subscribes and cleans up AirPlay and RemotePlayback state listeners", () => {
    const listeners = new Map<string, () => void>();
    const remoteListeners = new Map<string, () => void>();
    const video = {
      webkitCurrentPlaybackTargetIsWireless: false,
      addEventListener: (ev: string, fn: () => void) => listeners.set(ev, fn),
      removeEventListener: (ev: string) => listeners.delete(ev),
      remote: {
        state: "disconnected",
        addEventListener: (ev: string, fn: () => void) => remoteListeners.set(ev, fn),
        removeEventListener: (ev: string) => remoteListeners.delete(ev),
      },
    } as unknown as HTMLVideoElement & {
      webkitCurrentPlaybackTargetIsWireless: boolean;
      remote: { state: string };
    };

    const states: string[] = [];
    const unsub = subscribeCastState(video, (s) => states.push(s));
    expect(states).toEqual(["disconnected"]);

    video.remote.state = "connecting";
    remoteListeners.get("connecting")?.();
    expect(states.at(-1)).toBe("connecting");

    video.remote.state = "connected";
    remoteListeners.get("connect")?.();
    expect(states.at(-1)).toBe("connected");

    video.remote.state = "disconnected";
    video.webkitCurrentPlaybackTargetIsWireless = true;
    listeners.get("webkitcurrentplaybacktargetiswirelesschanged")?.();
    expect(states.at(-1)).toBe("connected");

    unsub();
    expect(listeners.size).toBe(0);
    expect(remoteListeners.size).toBe(0);
  });
});
