// Profiles by the time of day: moments at a clock time or at sunrise or sunset (with an offset), each bringing a profile, reached
// over a fade. Stateless: the profile due now is computed from the moments, so after a sleep or a change of time zone the next reading
// joins what is due without replaying what was missed. Local time is the system's (Date). Pure.

import { sunDay } from "./sun.ts";

export type MomentAt = { kind: "time"; minutes: number } | { kind: "sunrise" | "sunset"; offset: number };

export interface Moment {
  id: string;
  at: MomentAt;
  profile: string;
  /** Minutes to go from the previous moment's levels to this one's; 0 at once. */
  fadeMin: number;
  on: boolean;
}

export interface Place {
  lat: number;
  lon: number;
  name: string;
}

export interface Due {
  moment: string;
  profile: string;
  /** When the moment came. */
  since: number;
  /** While fading: the previous moment's profile and how far along, 0..1; null once done. */
  fade: { from: string; progress: number } | null;
}

const DAY_MS = 86_400_000;

const midnight = (ms: number, back: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime();
};

/** When a moment comes on the day starting at `day` (local midnight); null on a day without that crossing. */
export function instant(at: MomentAt, day: number, place: Place | null): number | null {
  const d = new Date(day);
  if (at.kind === "time") return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, at.minutes).getTime();
  if (!place) return null;
  const sun = sunDay(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime(), place.lat, place.lon);
  // Midnight sun: the day's profile all day, as if the sun had risen at midnight; polar night the same for the night's.
  if (sun.polar) return (sun.polar === "day") === (at.kind === "sunrise") ? day : null;
  const base = at.kind === "sunrise" ? sun.rise : sun.set;
  return base === null ? null : base + at.offset * 60_000;
}

/** The moment due at `now` and its fade; null without any moment that came in the last three days. */
export function dueAt(now: number, moments: readonly Moment[], place: Place | null): Due | null {
  const live = moments.filter((m) => m.on);
  const past: { m: Moment; at: number }[] = [];
  for (let back = 0; back < 4; back++) {
    const day = midnight(now, back);
    for (const m of live) {
      const at = instant(m.at, day, place);
      if (at !== null && at <= now) past.push({ m, at });
    }
  }
  if (!past.length) return null;
  past.sort((a, b) => b.at - a.at);
  const [cur, prev] = past;
  const fadeMs = Math.max(0, cur.m.fadeMin) * 60_000;
  const fading = fadeMs > 0 && prev && prev.m.profile !== cur.m.profile && now - cur.at < fadeMs;
  return { moment: cur.m.id, profile: cur.m.profile, since: cur.at, fade: fading ? { from: prev.m.profile, progress: (now - cur.at) / fadeMs } : null };
}

/** A level part way from `from` to `to`. */
export const blend = (from: number, to: number, progress: number): number => Math.round(from + (to - from) * Math.min(1, Math.max(0, progress)));

/** The next instant at which what is due may change (a moment or a fade step), for the next check; at most an hour away. */
export function nextCheck(now: number, moments: readonly Moment[], place: Place | null, due: Due | null): number {
  if (due?.fade) return now + 30_000;
  let next = now + 3_600_000;
  for (let ahead = 0; ahead < 2; ahead++) {
    const day = midnight(now, -ahead);
    for (const m of moments) {
      if (!m.on) continue;
      const at = instant(m.at, day, place);
      if (at !== null && at > now && at < next) next = at;
    }
  }
  return Math.max(now + 1000, Math.min(next, now + DAY_MS));
}

/** Saved moments made safe. */
export function normalizeMoments(raw: unknown): Moment[] {
  if (!Array.isArray(raw)) return [];
  const out: Moment[] = [];
  for (const m of raw) {
    if (typeof m !== "object" || m === null) continue;
    const { id, at, profile, fadeMin, on } = m as Partial<Moment>;
    if (typeof id !== "string" || typeof profile !== "string" || typeof at !== "object" || at === null) continue;
    let when: MomentAt | null = null;
    if (at.kind === "time" && typeof at.minutes === "number" && at.minutes >= 0 && at.minutes < 1440) when = { kind: "time", minutes: Math.round(at.minutes) };
    if ((at.kind === "sunrise" || at.kind === "sunset") && typeof at.offset === "number" && Math.abs(at.offset) <= 240) when = { kind: at.kind, offset: Math.round(at.offset) };
    if (!when) continue;
    out.push({ id, at: when, profile, fadeMin: typeof fadeMin === "number" ? Math.min(120, Math.max(0, Math.round(fadeMin))) : 0, on: on !== false });
    if (out.length >= 24) break;
  }
  return out;
}
