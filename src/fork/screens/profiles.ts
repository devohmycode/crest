// Screen profiles: saved levels for some screens, applied in one go. The format is versioned; a screen absent when a profile is
// applied or edited keeps its values. A profile never holds the input, the rotation nor the power mode. Pure.

import type { Screen, ScreenError, ScreenPermission } from "./types.ts";

/** What a profile can hold for one screen. */
export const PROFILE_SETTINGS = ["brightness", "contrast", "volume", "color"] as const;
export type ProfileSetting = (typeof PROFILE_SETTINGS)[number];
export type ProfileScreen = Partial<Record<ProfileSetting, number>>;

export const PROFILE_VERSION = 1;

export interface Profile {
  id: string;
  name: string;
  version: number;
  /** By screen id. */
  screens: Record<string, ProfileScreen>;
  /** Offered on the bar's widget and first in the panel. */
  favorite: boolean;
}

export const MAX_PROFILES = 24;

/** A new id, unlike every one in `taken`. */
export function profileId(taken: readonly string[], random: () => number = Math.random): string {
  for (;;) {
    const id = `p${Math.floor(random() * 36 ** 6).toString(36).padStart(6, "0")}`;
    if (!taken.includes(id)) return id;
  }
}

export function createProfile(list: readonly Profile[], name: string, random?: () => number): Profile {
  return { id: profileId(list.map((p) => p.id), random), name: name.trim().slice(0, 40), version: PROFILE_VERSION, screens: {}, favorite: false };
}

/** A setting's value for a profile: whole, 0..100 for the levels, a VCP code for the colour. */
function clean(setting: ProfileSetting, v: unknown): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return setting === "color" ? (v >= 0 && v <= 255 ? Math.round(v) : undefined) : Math.round(Math.min(100, Math.max(0, v)));
}

/**
 * `profile` with the current values of the screens and settings chosen: the chosen screens' entries are replaced, the others (absent
 * monitors among them) kept. `readings` holds what each screen gave; a setting not read is left out.
 */
export function capture(profile: Profile, readings: Record<string, ProfileScreen>, chosen: { screens: readonly string[]; settings: readonly ProfileSetting[] }): Profile {
  const screens = { ...profile.screens };
  for (const id of chosen.screens) {
    const own: ProfileScreen = {};
    for (const s of chosen.settings) {
      const v = clean(s, readings[id]?.[s]);
      if (v !== undefined) own[s] = v;
    }
    if (Object.keys(own).length) screens[id] = own;
    else delete screens[id];
  }
  return { ...profile, screens };
}

/** One value of one screen changed by hand in the profile's editor; `undefined` takes it out. */
export function setValue(profile: Profile, screen: string, setting: ProfileSetting, value: number | undefined): Profile {
  const own = { ...profile.screens[screen] };
  const v = clean(setting, value);
  if (v === undefined) delete own[setting];
  else own[setting] = v;
  const screens = { ...profile.screens };
  if (Object.keys(own).length) screens[screen] = own;
  else delete screens[screen];
  return { ...profile, screens };
}

export function duplicate(list: readonly Profile[], id: string, copyName: (name: string) => string): Profile[] {
  const at = list.findIndex((p) => p.id === id);
  if (at < 0 || list.length >= MAX_PROFILES) return [...list];
  const copy = { ...structuredClone(list[at]), id: profileId(list.map((p) => p.id)), name: copyName(list[at].name).slice(0, 40), favorite: false };
  return [...list.slice(0, at + 1), copy, ...list.slice(at + 1)];
}

/** Moves a profile by `by` places; the ids stay, so a shortcut or a rule keeps its profile. */
export function move(list: readonly Profile[], id: string, by: number): Profile[] {
  const from = list.findIndex((p) => p.id === id);
  if (from < 0) return [...list];
  const to = Math.min(list.length - 1, Math.max(0, from + by));
  const next = [...list];
  const [p] = next.splice(from, 1);
  next.splice(to, 0, p);
  return next;
}

/** Saved profiles made safe: a newer version than this build knows, an unknown shape or a repeated id is left out. */
export function normalizeProfiles(raw: unknown): Profile[] {
  if (!Array.isArray(raw)) return [];
  const out: Profile[] = [];
  for (const p of raw) {
    if (typeof p !== "object" || p === null) continue;
    const { id, name, version, screens, favorite } = p as Partial<Profile>;
    if (typeof id !== "string" || !/^[a-z0-9]{1,16}$/i.test(id) || out.some((o) => o.id === id)) continue;
    if (typeof version === "number" && version > PROFILE_VERSION) continue;
    const own: Record<string, ProfileScreen> = {};
    if (typeof screens === "object" && screens !== null)
      for (const [sid, values] of Object.entries(screens)) {
        if (typeof values !== "object" || values === null) continue;
        const kept: ProfileScreen = {};
        for (const s of PROFILE_SETTINGS) {
          const v = clean(s, (values as Record<string, unknown>)[s]);
          if (v !== undefined) kept[s] = v;
        }
        if (Object.keys(kept).length) own[sid] = kept;
      }
    out.push({ id, name: typeof name === "string" ? name.slice(0, 40) : "", version: PROFILE_VERSION, screens: own, favorite: favorite === true });
    if (out.length >= MAX_PROFILES) break;
  }
  return out;
}

export interface Step {
  screen: string;
  setting: ProfileSetting;
  value: number;
}

/**
 * The writes a profile asks for, screen by screen: only screens present and not blocked, not ambiguous unless associated, and the
 * colour only where it is allowed. Absent screens are simply not written: the profile keeps them.
 */
export function plan(profile: Profile, screens: readonly Screen[], perms: Record<string, ScreenPermission>, skipped?: StepResult[]): Step[] {
  const steps: Step[] = [];
  for (const [screen, own] of Object.entries(profile.screens)) {
    const s = screens.find((candidate) => candidate.id === screen);
    const perm = perms[screen] ?? {};
    const refused = !s ? "disconnected" : s.blocked || perm.exclude ? "denied" : s.ambiguous && !perm.associated ? "ambiguous" : null;
    for (const setting of PROFILE_SETTINGS) {
      const value = own[setting];
      if (value === undefined) continue;
      const error = refused ?? (setting === "color" && !perm.color ? "denied" : null);
      if (error) skipped?.push({ screen, setting, value, error });
      else steps.push({ screen, setting, value });
    }
  }
  return steps;
}

/** What was asked for but not written: the screens the profile holds that are absent now. */
export function absent(profile: Profile, screens: readonly Screen[]): string[] {
  return Object.keys(profile.screens).filter((id) => !screens.some((s) => s.id === id));
}

export interface StepResult extends Step {
  /** The level read back, or the error. */
  value: number;
  error: ScreenError | null;
}

/**
 * A profile's result as the panel and the island tell it: the failures on the screens present, out of their writes. A screen not
 * connected is said once, apart (its values stay in the profile), not counted again as a failure.
 */
export function outcome(results: readonly StepResult[], absentIds: readonly string[]): { failed: StepResult[]; total: number } {
  const present = results.filter((r) => !absentIds.includes(r.screen));
  return { failed: present.filter((r) => r.error), total: present.length };
}

/** The steps to try again: only those that failed for a reason that may pass (not unsupported nor refused). */
export function retryable(results: readonly StepResult[]): Step[] {
  return results.filter((r) => r.error && r.error !== "unsupported" && r.error !== "denied" && r.error !== "invalid").map(({ screen, setting, value }) => ({ screen, setting, value }));
}
