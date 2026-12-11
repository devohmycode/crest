// What Holmlet leaves out of Crest, and how. The code of a feature left out stays as crest wrote it, so a merge of crest stays small:
// crest's own lists lose its entries as each window starts (boot.ts), and every part of the app that reads them, the notch, the
// settings, the closed row, the bar, its search and the first-run presets, no longer sees it.

import { TOOL_IDS } from "../settings/tools.ts";
import { CLOSED_DEFAULTS, PART_IDS } from "../notch/row/parts.ts";
import { PRESETS } from "../features/setup/presets.ts";

export interface LeftOut {
  /** Tools of the open notch, ids of src/settings/tools.ts. */
  tools: readonly string[];
  /** Parts of the closed row and widgets of the bar, ids of src/notch/row/parts.ts. */
  parts: readonly string[];
  /** Settings held at one value: a dotted path into the settings, and the value it keeps. Their rows are hidden where they are drawn. */
  options: Readonly<Record<string, unknown>>;
}

/** The one list of what Holmlet leaves out. */
export const OFF: LeftOut = {
  tools: [],
  parts: [],
  options: {},
};

/** Takes the items `off` names out of `list` in place: crest's lists are constants, read by other modules as they load. */
export function drop<T>(list: readonly T[], off: (item: T) => boolean): void {
  const items = list as T[];
  for (let i = items.length - 1; i >= 0; i--) if (off(items[i])) items.splice(i, 1);
}

/**
 * Takes what `off` names out of crest's lists of tools, parts and presets, before any module reads them: the settings then drop the saved
 * entries as they load, and the bar its buttons and widgets. The open notch's tabs (src/notch/tabs.ts) drop theirs where they are listed.
 */
export function leaveOut(off: LeftOut): void {
  const tool = (id: string) => off.tools.includes(id), part = (id: string) => off.parts.includes(id);
  drop(TOOL_IDS, tool);
  drop(PART_IDS, part);
  drop(CLOSED_DEFAULTS.order, part);
  for (const id of off.parts) delete (CLOSED_DEFAULTS.parts as Record<string, boolean>)[id];
  for (const p of Object.values(PRESETS)) {
    drop(p.tools, tool);
    drop(p.parts, part);
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function hold<T>(obj: T, keys: readonly string[], value: unknown): T {
  if (!isObj(obj)) return obj;
  const [key, ...rest] = keys;
  const cur = obj[key];
  const next = rest.length ? hold(cur, rest, value) : value;
  return Object.is(cur, next) ? obj : ({ ...obj, [key]: next } as T);
}

/** `s` with every option of `options` at its value: the very same object when they all are already, or a path leads nowhere. */
export function holdOptions<T>(s: T, options: LeftOut["options"] = OFF.options): T {
  return Object.entries(options).reduce((cur, [path, value]) => hold(cur, path.split("."), value), s);
}
