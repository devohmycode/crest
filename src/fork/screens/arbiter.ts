// Which rule sets each screen's settings when several want to: a manual change held for a while, then the app in front, the time of
// day, Windows' theme, and the profile chosen for the start, in that order. One rule wins per screen and per setting. Pure.

import type { ProfileScreen, ProfileSetting } from "./profiles.ts";

export type Source = "manual" | "app" | "schedule" | "theme" | "startup";
export const PRIORITY: readonly Source[] = ["manual", "app", "schedule", "theme", "startup"];

/** What a rule asks for now. `rule` names it ("app:code.exe", "schedule:m1"), so a hold can tell when the rule in charge changes. */
export interface Claim {
  source: Exclude<Source, "manual">;
  rule: string;
  profile: string;
  values: Record<string, ProfileScreen>;
}

/** A level the user set by hand, kept for a while (`until`), or until the rule that was in charge changes (`until` null). */
export interface Hold {
  screen: string;
  setting: ProfileSetting;
  value: number;
  until: number | null;
  rule: string | null;
}

export interface Decision {
  value: number;
  source: Source;
  rule: string;
  profile: string | null;
}

export const keyOf = (screen: string, setting: string) => `${screen}/${setting}`;

/** The rule that wins each screen and setting without the holds. */
function winners(claims: readonly Claim[]): Map<string, Decision> {
  const out = new Map<string, Decision>();
  const ordered = [...claims].sort((a, b) => PRIORITY.indexOf(a.source) - PRIORITY.indexOf(b.source));
  for (const c of ordered)
    for (const [screen, values] of Object.entries(c.values))
      for (const [setting, value] of Object.entries(values)) {
        const key = keyOf(screen, setting);
        if (!out.has(key) && typeof value === "number") out.set(key, { value, source: c.source, rule: c.rule, profile: c.profile });
      }
  return out;
}

/** Each screen and setting's decision, and the holds still running (those spent at `now` are dropped). */
export function decide(claims: readonly Claim[], holds: readonly Hold[], now: number): { decisions: Map<string, Decision>; holds: Hold[] } {
  const decisions = winners(claims);
  const kept: Hold[] = [];
  for (const h of holds) {
    const key = keyOf(h.screen, h.setting);
    const rule = decisions.get(key)?.rule ?? null;
    const spent = h.until !== null ? now >= h.until : rule !== h.rule;
    if (spent) continue;
    kept.push(h);
    decisions.set(key, { value: h.value, source: "manual", rule: "manual", profile: null });
  }
  return { decisions, holds: kept };
}

/** A manual change: held `minutes` (0: until the rule in charge changes), in place of an older hold of the same screen and setting. */
export function hold(holds: readonly Hold[], claims: readonly Claim[], screen: string, setting: ProfileSetting, value: number, now: number, minutes: number): Hold[] {
  const rule = winners(claims).get(keyOf(screen, setting))?.rule ?? null;
  const rest = holds.filter((h) => !(h.screen === screen && h.setting === setting));
  return [...rest, { screen, setting, value, until: minutes > 0 ? now + minutes * 60_000 : null, rule }];
}

/**
 * The writes to make: decisions not from a hand (already set), not what the screen has now, and not what the rules last asked
 * for (a write that failed is not tried on every check; a new decision or a spent hold asks again).
 */
export function writes(decisions: Map<string, Decision>, current: (key: string) => number | null | undefined, asked: Map<string, number>): { key: string; value: number }[] {
  const out: { key: string; value: number }[] = [];
  for (const [key, d] of decisions) {
    if (d.source === "manual") continue;
    if (current(key) === d.value || asked.get(key) === d.value) continue;
    out.push({ key, value: d.value });
  }
  return out;
}

/** A saved hold list made safe; holds for a time already past are dropped. */
export function normalizeHolds(raw: unknown, now: number): Hold[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (h): h is Hold =>
      typeof h === "object" && h !== null && typeof h.screen === "string" && typeof h.setting === "string" && typeof h.value === "number" && (h.until === null || (typeof h.until === "number" && h.until > now)) && (h.rule === null || typeof h.rule === "string"),
  );
}
