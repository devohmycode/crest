// Global shortcuts for the screens: open the panel, move a brightness, recall a profile or switch an input, on a target chosen per
// shortcut. Saved in the format of Holmlet's other shortcuts (src/features/window/hotkeys.ts); one that collides with an earlier
// shortcut is left unregistered and flagged, the earlier one keeps it. Pure.

import { combinations, normalize } from "../../features/window/hotkeys.ts";

export type ShortcutAction = "open" | "up" | "down" | "profile" | "input";
export const SHORTCUT_ACTIONS: readonly ShortcutAction[] = ["open", "up", "down", "profile", "input"];

/** "primary", "pointer" (the screen under the mouse), "group" (the linked screens), or `screen:<id>`. */
export type Target = "primary" | "pointer" | "group" | `screen:${string}`;

export interface ScreenShortcut {
  id: string;
  keys: string;
  action: ShortcutAction;
  target: Target;
  /** For "profile". */
  profile?: string;
  /** For "input": the VCP value. */
  input?: number;
}

export const MAX_SHORTCUTS = 16;

export function isTarget(v: unknown): v is Target {
  return v === "primary" || v === "pointer" || v === "group" || (typeof v === "string" && /^screen:.{1,200}$/.test(v));
}

/** Saved shortcuts made safe: an unknown action, a key the platform cannot register or a repeated id is left out. */
export function normalizeShortcuts(raw: unknown): ScreenShortcut[] {
  if (!Array.isArray(raw)) return [];
  const out: ScreenShortcut[] = [];
  for (const s of raw) {
    if (typeof s !== "object" || s === null) continue;
    const { id, keys, action, target, profile, input } = s as Partial<ScreenShortcut>;
    if (typeof id !== "string" || !/^[a-z0-9]{1,16}$/i.test(id) || out.some((o) => o.id === id)) continue;
    if (!SHORTCUT_ACTIONS.includes(action as ShortcutAction)) continue;
    const item: ScreenShortcut = { id, keys: typeof keys === "string" ? normalize("open", keys) : "", action: action as ShortcutAction, target: isTarget(target) ? target : "primary" };
    if (action === "profile") item.profile = typeof profile === "string" ? profile : "";
    if (action === "input") item.input = typeof input === "number" && input > 0 && input < 256 ? Math.round(input) : 0;
    out.push(item);
    if (out.length >= MAX_SHORTCUTS) break;
  }
  return out;
}

/**
 * Which shortcuts collide with a combination already taken (Holmlet's own shortcuts and its tools', given as `taken`) or with an
 * earlier screen shortcut: by id, the text of the holder ("" for one of Holmlet's own).
 */
export function clashes(list: readonly ScreenShortcut[], taken: readonly string[]): Map<string, string> {
  const own = new Set(taken.flatMap((t) => combinations("open", t)).concat(taken.flatMap((t) => combinations("resize", t))));
  const out = new Map<string, string>();
  const mine = new Map<string, string>();
  for (const s of list) {
    const combos = combinations("open", s.keys);
    if (!combos.length) continue;
    if (combos.some((c) => own.has(c))) {
      out.set(s.id, "");
      continue;
    }
    const holder = combos.map((c) => mine.get(c)).find(Boolean);
    if (holder) {
      out.set(s.id, holder);
      continue;
    }
    for (const c of combos) mine.set(c, s.id);
  }
  return out;
}

/** screen_shortcuts' payload: action key (the shortcut's id) to accelerator, without those that collide or are not usable. */
export function shortcutKeys(list: readonly ScreenShortcut[], taken: readonly string[], usable: (s: ScreenShortcut) => boolean): Record<string, string> {
  const clash = clashes(list, taken);
  return Object.fromEntries(list.filter((s) => s.keys && !clash.has(s.id) && usable(s)).map((s) => [s.id, s.keys]));
}
