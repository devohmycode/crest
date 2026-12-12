// The brightness group: which screens follow a change made on one of them, and to which level. "same" puts every member at the level
// set; "offsets" keeps the gaps between them, from reference levels captured when the group formed or a profile was applied, so a level
// held at 0 or 100 comes back to its place once the group returns. Pure.

export type LinkMode = "same" | "offsets";
export const LINK_MODES: readonly LinkMode[] = ["same", "offsets"];

export interface GroupState {
  /** Each member's level when the group formed, a profile was applied or the user linked the screens again. */
  refs: Record<string, number>;
  /** How far the group moved from those levels, in points. */
  shift: number;
  /** A profile left the screens apart while every member should show the same level: they stay apart until linked again. */
  loose: boolean;
}

export const GROUP_EMPTY: GroupState = { refs: {}, shift: 0, loose: false };

const clamp = (n: number) => Math.round(Math.min(100, Math.max(0, n)));

/** The members: the screens that can take a brightness and are neither left out of the group nor out of every exchange. */
export function members(ids: readonly string[], outOfGroup: readonly string[]): string[] {
  return ids.filter((id) => !outOfGroup.includes(id));
}

/** The shifts that leave at least one member moving: past them every level is already held at 0 or 100. */
function bounds(refs: Record<string, number>, ids: readonly string[]): [number, number] {
  const levels = ids.map((id) => refs[id] ?? 0);
  return levels.length ? [-Math.max(...levels), 100 - Math.min(...levels)] : [0, 0];
}

/** References for every member: those kept, and the current level of one that joined since (50 when it was never read). */
function withRefs(group: GroupState, current: Record<string, number | null | undefined>, ids: readonly string[]): Record<string, number> {
  const refs: Record<string, number> = {};
  for (const id of ids) refs[id] = group.refs[id] ?? clamp((current[id] ?? 50) - group.shift);
  return refs;
}

export interface Propagation {
  /** The levels to send, by screen; the screen that moved is not in it. */
  targets: Record<string, number>;
  group: GroupState;
}

/**
 * `driver` was set to `level` (by the user, its buttons or Windows): the levels the other members take. A screen out of the group never
 * drives it; a loose group moves nobody.
 */
export function propagate(mode: LinkMode, group: GroupState, driver: string, level: number, current: Record<string, number | null | undefined>, ids: readonly string[]): Propagation {
  if (!ids.includes(driver) || group.loose) return { targets: {}, group };
  const others = ids.filter((id) => id !== driver);
  if (mode === "same") {
    const v = clamp(level);
    return { targets: Object.fromEntries(others.map((id) => [id, v])), group: { refs: Object.fromEntries(ids.map((id) => [id, v])), shift: 0, loose: false } };
  }
  const refs = withRefs(group, current, ids);
  const [lo, hi] = bounds(refs, ids);
  const shift = Math.min(hi, Math.max(lo, clamp(level) - refs[driver]));
  return { targets: Object.fromEntries(others.map((id) => [id, clamp(refs[id] + shift)])), group: { refs, shift, loose: false } };
}

/** The whole group moved by `delta` points (a shortcut, the tray's wheel, a script): every member's new level. */
export function nudge(mode: LinkMode, group: GroupState, delta: number, current: Record<string, number | null | undefined>, ids: readonly string[]): Propagation {
  if (!ids.length) return { targets: {}, group };
  if (mode === "same" || group.loose) {
    const targets = Object.fromEntries(ids.map((id) => [id, clamp((current[id] ?? 50) + delta)]));
    return { targets, group: mode === "same" && !group.loose ? { refs: { ...targets }, shift: 0, loose: false } : group };
  }
  const refs = withRefs(group, current, ids);
  const [lo, hi] = bounds(refs, ids);
  const shift = Math.min(hi, Math.max(lo, group.shift + delta));
  return { targets: Object.fromEntries(ids.map((id) => [id, clamp(refs[id] + shift)])), group: { refs, shift, loose: false } };
}

/** Where the group's own slider stands: the level every member shares, or with "offsets" the references' mean moved by the shift. */
export function position(mode: LinkMode, group: GroupState, current: Record<string, number | null | undefined>, ids: readonly string[]): number | null {
  if (!ids.length) return null;
  if (mode === "same" || group.loose) {
    const known = ids.map((id) => current[id]).filter((v): v is number => typeof v === "number");
    return known.length ? clamp(known.reduce((a, b) => a + b, 0) / known.length) : null;
  }
  const refs = withRefs(group, current, ids);
  return clamp(ids.reduce((a, id) => a + refs[id], 0) / ids.length + group.shift);
}

/** The group's own slider set to `level`: every member's new level, the gaps kept with "offsets". */
export function place(mode: LinkMode, group: GroupState, level: number, current: Record<string, number | null | undefined>, ids: readonly string[]): Propagation {
  if (!ids.length) return { targets: {}, group };
  if (mode === "same" || group.loose) {
    const v = clamp(level);
    return { targets: Object.fromEntries(ids.map((id) => [id, v])), group: { refs: Object.fromEntries(ids.map((id) => [id, v])), shift: 0, loose: false } };
  }
  const refs = withRefs(group, current, ids);
  const [lo, hi] = bounds(refs, ids);
  const mean = ids.reduce((a, id) => a + refs[id], 0) / ids.length;
  const shift = Math.min(hi, Math.max(lo, Math.round(level - mean)));
  return { targets: Object.fromEntries(ids.map((id) => [id, clamp(refs[id] + shift)])), group: { refs, shift, loose: false } };
}

/** Linked again (or for the first time): the levels now are the new references. */
export function relink(current: Record<string, number | null | undefined>, ids: readonly string[]): GroupState {
  return { refs: Object.fromEntries(ids.map((id) => [id, clamp(current[id] ?? 50)])), shift: 0, loose: false };
}

/**
 * A profile set these levels: they are the new references, and with "same" a profile that sets members apart leaves the group loose,
 * so the next change on one of them does not undo it.
 */
export function afterProfile(mode: LinkMode, group: GroupState, applied: Record<string, number>, ids: readonly string[]): GroupState {
  const refs = { ...group.refs };
  for (const id of ids) if (applied[id] !== undefined) refs[id] = clamp(applied[id]);
  const levels = new Set(ids.filter((id) => applied[id] !== undefined).map((id) => clamp(applied[id])));
  return { refs, shift: 0, loose: mode === "same" && levels.size > 1 };
}

/** The saved group, made safe to use. */
export function normalizeGroup(raw: unknown): GroupState {
  if (typeof raw !== "object" || raw === null) return GROUP_EMPTY;
  const g = raw as Partial<GroupState>;
  const refs: Record<string, number> = {};
  if (typeof g.refs === "object" && g.refs !== null)
    for (const [id, v] of Object.entries(g.refs)) if (typeof v === "number" && Number.isFinite(v)) refs[id] = clamp(v);
  const shift = typeof g.shift === "number" && Number.isFinite(g.shift) ? Math.round(Math.min(100, Math.max(-100, g.shift))) : 0;
  return { refs, shift, loose: g.loose === true };
}

/**
 * Writes the group itself made, so the change each one causes back (Rust reports a level it sees change) does not move the group again.
 * A level is spent once it came back, or after `ms`.
 */
export function echoes(ms = 3000) {
  const sent = new Map<string, { value: number; at: number }[]>();
  return {
    /** The group (or a profile, a shortcut) is about to set `id` to `value`. */
    note(id: string, value: number, now: number) {
      const list = (sent.get(id) ?? []).filter((e) => now - e.at < ms);
      list.push({ value: Math.round(value), at: now });
      sent.set(id, list);
    },
    /** Whether a reported level is one of those writes coming back; spends it. */
    spend(id: string, value: number, now: number): boolean {
      const list = (sent.get(id) ?? []).filter((e) => now - e.at < ms);
      const at = list.findIndex((e) => e.value === Math.round(value));
      if (at >= 0) list.splice(at, 1);
      sent.set(id, list);
      return at >= 0;
    },
  };
}
