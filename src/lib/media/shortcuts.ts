export type ShortcutAction =
  | "play"
  | "seek-back"
  | "seek-fwd"
  | "speed-down"
  | "speed-up"
  | "fullscreen"
  | "pip"
  | "mute"
  | "vol-up"
  | "vol-down";

const ACTION_ALIASES: Record<string, ShortcutAction> = {
  play: "play",
  seekBack: "seek-back",
  "seek-back": "seek-back",
  seekFwd: "seek-fwd",
  "seek-fwd": "seek-fwd",
  speedDown: "speed-down",
  "speed-down": "speed-down",
  speedUp: "speed-up",
  "speed-up": "speed-up",
  fullscreen: "fullscreen",
  pip: "pip",
  mute: "mute",
  volUp: "vol-up",
  "vol-up": "vol-up",
  volDown: "vol-down",
  "vol-down": "vol-down",
};

const DEFAULT_KEYS: Record<string, ShortcutAction> = {
  " ": "play",
  arrowleft: "seek-back",
  arrowright: "seek-fwd",
  s: "speed-down",
  d: "speed-up",
  f: "fullscreen",
  p: "pip",
  m: "mute",
  arrowup: "vol-up",
  arrowdown: "vol-down",
};

export function normalizeShortcutKey(raw: string): string {
  if (raw === " ") return " ";
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "space" || trimmed === "spacebar") return " ";
  return trimmed;
}

/**
 * 解析播放页键盘事件对应的动作：
 *  - 兼容设置页驼峰键名（seekBack/seekFwd/speedDown/speedUp）与播放页短横线名；
 *  - 将配置值 "Space" 归一映射为空格键 " "；
 *  - 已被用户重绑的动作，不再回落触发默认旧键。
 */
export function resolveShortcutAction(
  key: string,
  custom: Record<string, string> = {},
): ShortcutAction | null {
  const pressed = normalizeShortcutKey(key);
  if (!pressed) return null;

  const customMap = new Map<string, ShortcutAction>();
  const overriddenActions = new Set<ShortcutAction>();

  for (const [rawAction, rawKey] of Object.entries(custom)) {
    const action = ACTION_ALIASES[rawAction];
    const bound = normalizeShortcutKey(rawKey);
    if (!action || !bound) continue;
    overriddenActions.add(action);
    customMap.set(bound, action);
  }

  const customHit = customMap.get(pressed);
  if (customHit) return customHit;

  const defaultHit = DEFAULT_KEYS[pressed];
  if (!defaultHit || overriddenActions.has(defaultHit)) return null;
  return defaultHit;
}
