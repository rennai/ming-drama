import { describe, expect, it } from "vitest";
import { normalizeShortcutKey, resolveShortcutAction } from "@/lib/media/shortcuts";

describe("播放页快捷键解析", () => {
  it("默认按键全部正确映射", () => {
    expect(resolveShortcutAction(" ")).toBe("play");
    expect(resolveShortcutAction("ArrowLeft")).toBe("seek-back");
    expect(resolveShortcutAction("ArrowRight")).toBe("seek-fwd");
    expect(resolveShortcutAction("s")).toBe("speed-down");
    expect(resolveShortcutAction("D")).toBe("speed-up");
    expect(resolveShortcutAction("f")).toBe("fullscreen");
    expect(resolveShortcutAction("p")).toBe("pip");
    expect(resolveShortcutAction("m")).toBe("mute");
    expect(resolveShortcutAction("ArrowUp")).toBe("vol-up");
    expect(resolveShortcutAction("ArrowDown")).toBe("vol-down");
  });

  it("兼容设置页驼峰键名与 Space 别名", () => {
    const custom = {
      play: "Space",
      seekBack: "j",
      seekFwd: "l",
      speedDown: "z",
      speedUp: "x",
      fullscreen: "Enter",
      pip: "i",
    };
    expect(normalizeShortcutKey(" Space ")).toBe(" ");
    expect(resolveShortcutAction(" ", custom)).toBe("play");
    expect(resolveShortcutAction("j", custom)).toBe("seek-back");
    expect(resolveShortcutAction("l", custom)).toBe("seek-fwd");
    expect(resolveShortcutAction("z", custom)).toBe("speed-down");
    expect(resolveShortcutAction("x", custom)).toBe("speed-up");
    expect(resolveShortcutAction("Enter", custom)).toBe("fullscreen");
    expect(resolveShortcutAction("i", custom)).toBe("pip");
  });

  it("用户重绑动作后，默认旧键不再触发该动作", () => {
    const custom = { play: "k", seekBack: "j" };
    expect(resolveShortcutAction("k", custom)).toBe("play");
    expect(resolveShortcutAction(" ", custom)).toBeNull();
    expect(resolveShortcutAction("j", custom)).toBe("seek-back");
    expect(resolveShortcutAction("ArrowLeft", custom)).toBeNull();
    // 未重绑的动作仍走默认键
    expect(resolveShortcutAction("ArrowRight", custom)).toBe("seek-fwd");
  });
});
