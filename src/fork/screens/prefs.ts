// What the screens module saves: each monitor's own choices (name, card, permissions, labels), the brightness group, the profiles,
// the rules that apply them, the shortcuts and the tray's wheel. Kept apart from crest's settings (key notch:screens), so crest's
// settings type stays as it is; the group's on/off switch remains crest's display.brightnessAll. Pure.

import { GROUP_EMPTY, normalizeGroup, type GroupState, type LinkMode } from "./link.ts";
import { normalizeProfiles, type Profile } from "./profiles.ts";
import { normalizeMoments, type Moment, type Place } from "./schedule.ts";
import { isTarget, normalizeShortcuts, type ScreenShortcut, type Target } from "./shortcuts.ts";
import { validPlace } from "./sun.ts";
import { normalizeLabels } from "./vcp.ts";
import type { ChoiceSetting, ScreenConfig, ScreenPermission } from "./types.ts";

export interface ScreenOwn {
  /** A name of the user's; "" shows the model. */
  alias: string;
  /** The card is not in the panel (the screen still takes every command). */
  hidden: boolean;
  /** Out of every exchange: no DDC/CI request at all, not even the brightness follow. */
  exclude: boolean;
  /** Settable on its own, never moved by the group nor moving it. */
  outOfGroup: boolean;
  /** The colour preset, the input and the power mode, each switched on by hand; off on a new install. */
  color: boolean;
  input: boolean;
  power: boolean;
  /** The user confirmed which monitor an ambiguous identity is. */
  associated: boolean;
  labels: Partial<Record<ChoiceSetting, Record<string, string>>>;
  /** Inputs offered as buttons on the card. */
  quickInputs: number[];
  /** The colour preset read before Holmlet first changed it, for the way back; null when it could not be read. */
  initialColor: number | null;
}

export const OWN_DEFAULTS: ScreenOwn = { alias: "", hidden: false, exclude: false, outOfGroup: false, color: false, input: false, power: false, associated: false, labels: {}, quickInputs: [], initialColor: null };

/** An app that brings a profile while it is in front, on every screen or only on the one its window is on. */
export interface AppRule {
  id: string;
  /** The program's file name, lower case ("code.exe"). */
  exe: string;
  profile: string;
  target: "all" | "window";
  on: boolean;
}

export interface Automation {
  /** Every rule rests: nothing is written by a rule. */
  paused: boolean;
  /** For sunrise and sunset. */
  place: Place | null;
  moments: Moment[];
  /** Profiles that follow Windows' light and dark mode; "" for none. */
  theme: { light: string; dark: string };
  apps: AppRule[];
  /** How long a change made by hand holds against the rules, in minutes; 0 until the rule in charge changes. */
  holdMin: number;
}

export const HOLD_CHOICES = [0, 15, 60, 240] as const;

export interface ScreenPrefs {
  /** The module runs: Rust leaves its own brightness follow to it. Off, Holmlet's brightness behaves as before. */
  enabled: boolean;
  /** After a change of monitors or a wake, how long before the screens are listed again. */
  delayMs: number;
  mode: LinkMode;
  group: GroupState;
  screens: Record<string, ScreenOwn>;
  /** Models that never receive a DDC/CI request (a model known to misbehave). */
  excludedModels: string[];
  /** Labels for colour presets and inputs on every screen. */
  labels: Partial<Record<ChoiceSetting, Record<string, string>>>;
  profiles: Profile[];
  /** The profile applied when Holmlet starts; "" for none. Never the input, the rotation nor the power mode. */
  startup: string;
  automation: Automation;
  shortcuts: ScreenShortcut[];
  /** The wheel over Holmlet's tray icon moves a brightness; off by default. */
  wheel: { on: boolean; target: Target };
  /** Changes made from the panel's shortcuts, the wheel, a profile or a script show in the island. */
  osd: boolean;
}

export const DELAYS = [1000, 2000, 5000, 10000] as const;

export const PREFS_DEFAULTS: ScreenPrefs = {
  enabled: true,
  delayMs: 2000,
  mode: "same",
  group: GROUP_EMPTY,
  screens: {},
  excludedModels: [],
  labels: {},
  profiles: [],
  startup: "",
  automation: { paused: false, place: null, moments: [], theme: { light: "", dark: "" }, apps: [], holdMin: 0 },
  shortcuts: [],
  wheel: { on: false, target: "pointer" },
  osd: true,
};

const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function normalizeOwn(raw: unknown): ScreenOwn {
  const o = obj(raw);
  const quick = Array.isArray(o.quickInputs) ? o.quickInputs.filter((n): n is number => typeof n === "number" && n > 0 && n < 256).slice(0, 6) : [];
  return {
    alias: typeof o.alias === "string" ? o.alias.trim().slice(0, 40) : "",
    hidden: bool(o.hidden, false),
    exclude: bool(o.exclude, false),
    outOfGroup: bool(o.outOfGroup, false),
    // Only an explicit true allows them: the switch is the consent.
    color: o.color === true,
    input: o.input === true,
    power: o.power === true,
    associated: o.associated === true,
    labels: normalizeLabels(o.labels),
    quickInputs: [...new Set(quick)],
    initialColor: typeof o.initialColor === "number" && o.initialColor >= 0 && o.initialColor < 256 ? o.initialColor : null,
  };
}

function normalizeApps(raw: unknown): AppRule[] {
  if (!Array.isArray(raw)) return [];
  const out: AppRule[] = [];
  for (const r of raw) {
    const a = obj(r);
    if (typeof a.id !== "string" || typeof a.exe !== "string" || !a.exe.trim() || typeof a.profile !== "string") continue;
    out.push({ id: a.id, exe: a.exe.trim().toLowerCase().slice(0, 80), profile: a.profile, target: a.target === "window" ? "window" : "all", on: a.on !== false });
    if (out.length >= 24) break;
  }
  return out;
}

export function normalizePrefs(raw: unknown): ScreenPrefs {
  const p = obj(raw);
  const d = PREFS_DEFAULTS;
  const a = obj(p.automation);
  const theme = obj(a.theme);
  const wheel = obj(p.wheel);
  const screens: Record<string, ScreenOwn> = {};
  for (const [id, own] of Object.entries(obj(p.screens))) screens[id] = normalizeOwn(own);
  return {
    enabled: bool(p.enabled, d.enabled),
    delayMs: (DELAYS as readonly unknown[]).includes(p.delayMs) ? (p.delayMs as number) : d.delayMs,
    mode: p.mode === "offsets" ? "offsets" : "same",
    group: normalizeGroup(p.group),
    screens,
    excludedModels: Array.isArray(p.excludedModels) ? [...new Set(p.excludedModels.filter((m): m is string => typeof m === "string" && !!m.trim()).map((m) => m.trim()))].slice(0, 32) : [],
    labels: normalizeLabels(p.labels),
    profiles: normalizeProfiles(p.profiles),
    startup: typeof p.startup === "string" ? p.startup : "",
    automation: {
      paused: bool(a.paused, false),
      place: validPlace(a.place),
      moments: normalizeMoments(a.moments),
      theme: { light: typeof theme.light === "string" ? theme.light : "", dark: typeof theme.dark === "string" ? theme.dark : "" },
      apps: normalizeApps(a.apps),
      holdMin: (HOLD_CHOICES as readonly unknown[]).includes(a.holdMin) ? (a.holdMin as number) : 0,
    },
    shortcuts: normalizeShortcuts(p.shortcuts),
    wheel: { on: wheel.on === true, target: isTarget(wheel.target) ? wheel.target : "pointer" },
    osd: bool(p.osd, d.osd),
  };
}

/** A screen's own choices, the defaults for one never seen. */
export const ownOf = (prefs: ScreenPrefs, id: string): ScreenOwn => prefs.screens[id] ?? OWN_DEFAULTS;

/** What Rust enforces for each screen. */
export function permissions(prefs: ScreenPrefs): Record<string, ScreenPermission> {
  return Object.fromEntries(Object.entries(prefs.screens).map(([id, o]) => [id, { exclude: o.exclude, color: o.color, input: o.input, power: o.power, associated: o.associated }]));
}

export function configOf(prefs: ScreenPrefs, trayWheel: boolean): ScreenConfig {
  return { enabled: prefs.enabled, delayMs: prefs.delayMs, trayWheel, permissions: permissions(prefs), excludedModels: prefs.excludedModels };
}

/** A deleted profile leaves no rule, startup choice or shortcut pointing at it. */
export function withoutProfile(prefs: ScreenPrefs, id: string): ScreenPrefs {
  const a = prefs.automation;
  return {
    ...prefs,
    profiles: prefs.profiles.filter((p) => p.id !== id),
    startup: prefs.startup === id ? "" : prefs.startup,
    automation: {
      ...a,
      moments: a.moments.filter((m) => m.profile !== id),
      apps: a.apps.filter((r) => r.profile !== id),
      theme: { light: a.theme.light === id ? "" : a.theme.light, dark: a.theme.dark === id ? "" : a.theme.dark },
    },
    shortcuts: prefs.shortcuts.filter((s) => !(s.action === "profile" && s.profile === id)),
  };
}

/** A screen's choices back to the defaults (Reset in its settings); its profiles' values stay. */
export function resetOwn(prefs: ScreenPrefs, id: string): ScreenPrefs {
  const screens = { ...prefs.screens };
  delete screens[id];
  return { ...prefs, screens, shortcuts: prefs.shortcuts.filter((s) => s.target !== `screen:${id}`) };
}
