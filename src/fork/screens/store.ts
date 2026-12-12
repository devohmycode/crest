// The screens module's stores: its saved choices (notch:screens, every window) and what is known now in this window (the screens,
// their levels as last confirmed and by whom, a profile's last result, the confirmations waiting).

import { createStore, setAside } from "../../lib/store";
import { isNative } from "../../platform/native";
import { screensApi, screensAvailable } from "./bridge";
import { PREFS_DEFAULTS, normalizePrefs, ownOf, type ScreenOwn, type ScreenPrefs } from "./prefs";
import type { StepResult } from "./profiles";
import type { Source } from "./arbiter";
import { screenError, type Choices, type Screen, type ScreenError, type Setting } from "./types";

export const screenPrefs = createStore<ScreenPrefs>(PREFS_DEFAULTS, { persist: "screens" });
try {
  screenPrefs.set(normalizePrefs);
} catch {
  setAside("notch:screens", localStorage.getItem("notch:screens"));
  screenPrefs.set(PREFS_DEFAULTS);
}

export function updatePrefs(f: (p: ScreenPrefs) => ScreenPrefs) {
  screenPrefs.set((p) => normalizePrefs(f(p)));
}

export function updateOwn(id: string, patch: Partial<ScreenOwn>) {
  updatePrefs((p) => ({ ...p, screens: { ...p.screens, [id]: { ...ownOf(p, id), ...patch } } }));
}

/** Why Rust refused the screen shortcuts last time they were sent, null when it took them; saved so the settings window reads it. */
export const keysError = createStore<string | null>(null, { persist: "screens-keys" });

/** The module has the brightness group: Rust's old follow rests and brightness_set no longer sets every screen itself. */
export const ownsLink = (): boolean => screensAvailable && isNative && screenPrefs.get().enabled;

/** Who made a level: the user (panel, overview, keys), the monitor's buttons or Windows, a rule, a shortcut, the tray's wheel, a script. */
export type Origin = "read" | "user" | "outside" | "group" | "profile" | Source | "shortcut" | "wheel" | "cli";

export interface Reading {
  value: number | null;
  error: ScreenError | null;
  origin: Origin;
  at: number;
}

export interface ApplyReport {
  profile: string;
  name: string;
  results: StepResult[];
  absent: string[];
  at: number;
}

/** A change that waits for the user's yes: an input or a power mode asked by a shortcut or a script. */
export interface Pending {
  screen: string;
  setting: "input" | "power";
  value: number;
  resolve: (ok: boolean) => void;
}

export interface ScreensState {
  screens: Screen[];
  /** The inventory came at least once. */
  listed: boolean;
  listing: boolean;
  values: Record<string, Partial<Record<Setting, Reading>>>;
  choices: Record<string, Choices>;
  report: ApplyReport | null;
  /** A rotation to keep or undo, until `until`. */
  rotation: { screen: string; from: number; to: number; until: number } | null;
  pending: Pending | null;
  /** The rule in charge, for the panel's line: a profile's name and where it comes from. */
  rule: { source: Source; profile: string } | null;
}

export const screensState = createStore<ScreensState>({ screens: [], listed: false, listing: false, values: {}, choices: {}, report: null, rotation: null, pending: null, rule: null });

export function setReading(id: string, setting: Setting, reading: Reading) {
  screensState.set((s) => ({ ...s, values: { ...s.values, [id]: { ...s.values[id], [setting]: reading } } }));
}

export const levelOf = (id: string, setting: Setting): number | null => screensState.get().values[id]?.[setting]?.value ?? null;

let inventory = 0;
/** Lists the screens again (the Refresh button, a change of monitors): levels of screens gone are forgotten. */
export async function relist(): Promise<Screen[]> {
  const generation = ++inventory;
  screensState.set((s) => ({ ...s, listing: true }));
  const screens = await screensApi.list().catch(() => [] as Screen[]);
  if (generation !== inventory) return screensState.get().screens;
  screensState.set((s) => {
    const keep = new Set(screens.map((x) => x.id));
    const values = Object.fromEntries(Object.entries(s.values).filter(([id]) => keep.has(id)));
    return { ...s, screens, values, listed: true, listing: false };
  });
  return screens;
}

/** Reads one setting of one screen once (the panel as it opens, a card unfolded), never on a timer. */
export async function readOnce(id: string, setting: Setting): Promise<void> {
  const before = screensState.get().values[id]?.[setting];
  const generation = inventory;
  const current = () => generation === inventory && screensState.get().values[id]?.[setting] === before;
  try {
    const value = await screensApi.get(id, setting);
    if (current()) setReading(id, setting, { value, error: null, origin: "read", at: Date.now() });
  } catch (e) {
    if (current()) setReading(id, setting, { value: levelOf(id, setting), error: screenError(e), origin: "read", at: Date.now() });
  }
}

/** The discrete choices already known for a screen (no scan). */
export async function loadChoices(id: string): Promise<void> {
  const choices = await screensApi.choices(id).catch(() => ({}) as Choices);
  screensState.set((s) => ({ ...s, choices: { ...s.choices, [id]: choices } }));
}

/** The name shown for a screen: the user's, else its model, else its display's number. */
export function screenName(screen: Screen, prefs: ScreenPrefs, index: number): string {
  return ownOf(prefs, screen.id).alias || screen.model || `#${index + 1}`;
}
