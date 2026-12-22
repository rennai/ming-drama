import { describe, expect, it } from "vitest";
import type { PlayLinkResponse } from "@/lib/play-link";
import { isLandscapeVideo } from "@/lib/media/orientation";

function makeLink(overrides: Partial<PlayLinkResponse> = {}): PlayLinkResponse {
  return {
    url: "https://cdn.example.com/v.mp4",
    quality: "1080P",
    codec: "h264",
    encrypted: false,
    degraded: false,
    variants: [],
    ...overrides,
  };
}

describe("isLandscapeVideo", () => {
  it("uses live video dimensions when available", () => {
    expect(isLandscapeVideo({ videoWidth: 1920, videoHeight: 1080 }, null)).toBe(true);
    expect(isLandscapeVideo({ videoWidth: 1080, videoHeight: 1920 }, null)).toBe(false);
    expect(isLandscapeVideo({ videoWidth: 1080, videoHeight: 1080 }, null)).toBe(false);
  });

  it("prefers live video dimensions over variant metadata", () => {
    const link = makeLink({
      variants: [
        { quality: "1080P", codec: "h264", width: 1080, height: 1920, encrypted: false, url: "https://cdn.example.com/v.mp4" },
      ],
    });
    expect(isLandscapeVideo({ videoWidth: 1280, videoHeight: 720 }, link)).toBe(true);
  });

  it("falls back to matching variant metadata when video dimensions are not ready", () => {
    const link = makeLink({
      url: "https://cdn.example.com/land.mp4",
      variants: [
        { quality: "720P", codec: "h264", width: 720, height: 1280, encrypted: false, url: "https://cdn.example.com/port.mp4" },
        { quality: "1080P", codec: "h264", width: 1920, height: 1080, encrypted: false, url: "https://cdn.example.com/land.mp4" },
      ],
    });
    expect(isLandscapeVideo({ videoWidth: 0, videoHeight: 0 }, link)).toBe(true);
    expect(isLandscapeVideo(null, link)).toBe(true);
  });

  it("matches by quality and codec when url differs from variant url", () => {
    const link = makeLink({
      url: "https://cdn.example.com/signed.mp4",
      quality: "720P",
      codec: "hevc",
      variants: [
        { quality: "1080P", codec: "h264", width: 1080, height: 1920, encrypted: false, url: "https://cdn.example.com/a.mp4" },
        { quality: "720P", codec: "hevc", width: 1280, height: 720, encrypted: false, url: "https://cdn.example.com/b.mp4" },
      ],
    });
    expect(isLandscapeVideo({ videoWidth: 0, videoHeight: 0 }, link)).toBe(true);
  });

  it("returns false when dimensions are unknown or zero", () => {
    const link = makeLink({
      variants: [
        { quality: "1080P", codec: "h264", width: 0, height: 0, encrypted: false, url: "https://cdn.example.com/v.mp4" },
      ],
    });
    expect(isLandscapeVideo({ videoWidth: 0, videoHeight: 0 }, link)).toBe(false);
    expect(isLandscapeVideo(null, null)).toBe(false);
  });
});
