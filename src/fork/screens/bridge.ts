// The screens module's commands and events (Rust: src-tauri, Windows only). In the browser and the demo, two sample monitors answer,
// so the panel can be designed and tried without the app; on a Mac or Linux the module lists no screen.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isNative, noWinApis } from "../../platform/native";
import type { Choices, CliRequest, Screen, ScreenChanged, ScreenConfig, ScreenContext, ScreenLevel, Setting } from "./types";
import { normalizeChoices } from "./vcp";

/** The module has a backend here: Windows in the app, or the sample monitors in the browser. */
export const screensAvailable = !noWinApis;
const real = isNative && !noWinApis;

export interface ScreenEvents {
  shortcut?: (action: string) => void;
  wheel?: (notches: number) => void;
  topology?: () => void;
  external?: (e: ScreenLevel) => void;
  manual?: (e: ScreenLevel) => void;
  changed?: (e: ScreenChanged) => void;
  cli?: (req: CliRequest) => void;
}

// ---------- Sample monitors (browser and demo) ----------

type Sample = Screen & { values: Partial<Record<Setting, number>>; choices: Choices; unsupported: Setting[] };

const samples: Sample[] = [
  {
    id: "BOE0A1B-internal",
    name: "\\\\.\\DISPLAY1",
    model: "BOE 0A1B",
    primary: true,
    internal: true,
    ambiguous: false,
    blocked: false,
    rotation: 0,
    values: { brightness: 65 },
    choices: {},
    unsupported: ["contrast", "volume", "color", "input", "power"],
  },
  {
    id: "DEL41A8-7HKLM23-DP2",
    name: "\\\\.\\DISPLAY2",
    model: "DELL U2720Q",
    primary: false,
    internal: false,
    ambiguous: false,
    blocked: false,
    rotation: 0,
    values: { brightness: 45, contrast: 75, volume: 30, color: 5, input: 15, power: 1 },
    choices: { color: [1, 5, 6, 11], input: [15, 17, 27], power: [1, 4] },
    unsupported: [],
  },
];

const local = new Set<ScreenEvents>();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sample = (id: string) => samples.find((s) => s.id === id);
const originalRotation = new Map<string, number>();

async function sampleSet(id: string, setting: Setting, value: number, confirm: boolean): Promise<number> {
  await wait(120);
  const s = sample(id);
  if (!s) throw "disconnected";
  if (s.unsupported.includes(setting)) throw "unsupported";
  if ((setting === "input" || setting === "power") && !confirm) throw "denied";
  if ((setting === "color" || setting === "input" || setting === "power") && !s.choices[setting]?.includes(value)) throw "invalid";
  if (setting === "rotation") {
    if (![0, 90, 180, 270].includes(value)) throw "invalid";
    if (!originalRotation.has(id)) originalRotation.set(id, s.rotation);
    s.rotation = value;
  } else s.values[setting] = setting === "brightness" || setting === "contrast" || setting === "volume" ? Math.round(Math.min(100, Math.max(0, value))) : value;
  const confirmed = setting === "rotation" ? s.rotation : s.values[setting]!;
  local.forEach((h) => h.changed?.({ id, setting, value: confirmed }));
  return confirmed;
}

// ---------- Commands ----------

const strip = (s: Sample): Screen => ({ id: s.id, name: s.name, model: s.model, primary: s.primary, internal: s.internal, ambiguous: s.ambiguous, blocked: s.blocked, rotation: s.rotation });

export const screensApi = {
  current: (): Promise<string> => real ? invoke<string>("screen_current") : Promise.resolve(samples[0].id),
  list: (): Promise<Screen[]> => (real ? invoke<Screen[]>("screen_list") : Promise.resolve(screensAvailable && !isNative ? samples.map(strip) : [])),
  configure: (config: ScreenConfig): Promise<void> => (real ? invoke<void>("screen_configure", { config }) : Promise.resolve()),
  clearBlock: (id: string): Promise<void> => (real ? invoke<void>("screen_clear_block", { id }) : Promise.resolve()),
  get: async (id: string, setting: Setting): Promise<number> => {
    if (real) return invoke<number>("screen_get", { id, setting });
    await wait(80);
    const s = sample(id);
    if (!s) throw "disconnected";
    if (s.unsupported.includes(setting)) throw "unsupported";
    return setting === "rotation" ? s.rotation : (s.values[setting] ?? 50);
  },
  set: (id: string, setting: Setting, value: number, confirm = false): Promise<number> =>
    real ? invoke<number>("screen_set", { id, setting, value: Math.round(value), confirm }) : sampleSet(id, setting, value, confirm),
  /** Reads the screen's capabilities after the user was warned; Rust keeps them on disk. */
  probe: async (id: string): Promise<Choices> => {
    if (real) return normalizeChoices(await invoke<unknown>("screen_probe", { id, confirm: true }));
    await wait(400);
    return { ...(sample(id)?.choices ?? {}) };
  },
  /** The capabilities already read, without asking the screen. */
  choices: (id: string): Promise<Choices> => (real ? invoke<unknown>("screen_choices", { id }).then(normalizeChoices) : Promise.resolve({ ...(sample(id)?.choices ?? {}) })),
  confirmRotation: (id: string, keep: boolean): Promise<void> => {
    if (real) return invoke<void>("screen_confirm_rotation", { id, keep });
    const s = sample(id);
    if (s && !keep) s.rotation = originalRotation.get(id) ?? s.rotation;
    originalRotation.delete(id);
    return Promise.resolve();
  },
  identify: (): Promise<void> => (real ? invoke<void>("screen_identify") : Promise.resolve()),
  context: (): Promise<ScreenContext | null> => (real ? invoke<ScreenContext>("screen_context").catch(() => null) : Promise.resolve(null)),
  shortcuts: (keys: Record<string, string>): Promise<void> => (real ? invoke<void>("screen_shortcuts", { keys }) : Promise.resolve()),
  reply: (request: number, result: unknown, error: string | null): Promise<void> => (real ? invoke<void>("screen_reply", { request, result, error }) : Promise.resolve()),
};

/** Topology and confirmed levels also reach the bar on each monitor. */
export function onScreens(h: ScreenEvents): () => void {
  if (!real) {
    local.add(h);
    return () => local.delete(h);
  }
  const offs = [
    h.shortcut && listen<string>("screen://shortcut", (e) => h.shortcut!(e.payload)),
    h.wheel && listen<number>("screen://wheel", (e) => h.wheel!(e.payload)),
    h.topology && listen("screen://topology", () => h.topology!()),
    h.external && listen<ScreenLevel>("screen://external", (e) => h.external!(e.payload)),
    h.manual && listen<ScreenLevel>("screen://manual", (e) => h.manual!(e.payload)),
    h.changed && listen<ScreenChanged>("screen://changed", (e) => h.changed!(e.payload)),
    h.cli && listen<CliRequest>("screen://cli", (e) => h.cli!(e.payload)),
  ].filter((p) => !!p);
  return () => offs.forEach((off) => void off.then((f) => f()));
}
