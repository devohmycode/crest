process.env.TZ = "Europe/Paris";

import { test } from "node:test";
import assert from "node:assert/strict";
import { blend, dueAt, instant, nextCheck, normalizeMoments, type Moment } from "./schedule.ts";
import { sunDay } from "./sun.ts";

const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const time = (id: string, h: number, profile: string, fadeMin = 0): Moment => ({ id, at: { kind: "time", minutes: h * 60 }, profile, fadeMin, on: true });

const paris = { lat: 48.8566, lon: 2.3522, name: "Paris" };
const tromso = { lat: 69.6492, lon: 18.9553, name: "Tromsø" };

test("past midnight, the evening's moment is still due", () => {
  const moments = [time("day", 7, "Bureau"), time("night", 23, "Nuit")];
  assert.equal(dueAt(at(2026, 12, 12, 0, 30), moments, null)?.profile, "Nuit");
  assert.equal(dueAt(at(2026, 12, 12, 6, 59), moments, null)?.profile, "Nuit");
  assert.equal(dueAt(at(2026, 12, 12, 7, 0), moments, null)?.profile, "Bureau");
});

test("on the night the clocks go forward, a moment at 02:30 comes at 03:30 and the day still works", () => {
  const moments = [time("a", 2.5, "Nuit"), time("b", 8, "Bureau")];
  assert.equal(instant({ kind: "time", minutes: 150 }, at(2026, 3, 29, 0), null), at(2026, 3, 29, 3, 30));
  assert.equal(dueAt(at(2026, 3, 29, 3, 0), moments, null)?.profile, "Bureau");
  assert.equal(dueAt(at(2026, 3, 29, 4, 0), moments, null)?.profile, "Nuit");
  // Going back in October: 02:30 comes once, the first time.
  assert.equal(dueAt(at(2026, 10, 25, 9, 0), moments, null)?.profile, "Bureau");
});

test("sunrise and sunset in Paris at midsummer, within a few minutes", () => {
  const sun = sunDay(Date.UTC(2026, 5, 21, 12), paris.lat, paris.lon);
  const hm = (ms: number | null) => new Date(ms!).toISOString().slice(11, 16);
  assert.ok(Math.abs(Date.parse(`2026-06-21T${hm(sun.rise)}:00Z`) - Date.parse("2026-06-21T03:47:00Z")) < 5 * 60_000, hm(sun.rise));
  assert.ok(Math.abs(Date.parse(`2026-06-21T${hm(sun.set)}:00Z`) - Date.parse("2026-06-21T19:58:00Z")) < 5 * 60_000, hm(sun.set));
});

test("a day without sunset keeps the day's profile, a polar night the night's", () => {
  const moments: Moment[] = [
    { id: "r", at: { kind: "sunrise", offset: 0 }, profile: "Jour", fadeMin: 0, on: true },
    { id: "s", at: { kind: "sunset", offset: 0 }, profile: "Nuit", fadeMin: 0, on: true },
  ];
  assert.equal(sunDay(Date.UTC(2026, 5, 21, 12), tromso.lat, tromso.lon).polar, "day");
  assert.equal(dueAt(at(2026, 6, 21, 23, 0), moments, tromso)?.profile, "Jour");
  assert.equal(dueAt(at(2026, 12, 21, 12, 0), moments, tromso)?.profile, "Nuit");
  assert.equal(dueAt(at(2026, 6, 21, 23, 0), moments, null), null);
});

test("a fade goes from the previous profile to the new one, then stops", () => {
  const moments = [time("day", 7, "Bureau"), time("night", 21, "Nuit", 30)];
  const half = dueAt(at(2026, 12, 12, 21, 15), moments, null);
  assert.deepEqual(half?.fade, { from: "Bureau", progress: 0.5 });
  assert.equal(blend(60, 20, 0.5), 40);
  assert.equal(dueAt(at(2026, 12, 12, 21, 30), moments, null)?.fade, null);
  assert.equal(nextCheck(at(2026, 12, 12, 21, 15), moments, null, half), at(2026, 12, 12, 21, 15) + 30_000);
  assert.equal(nextCheck(at(2026, 12, 12, 20, 30), moments, null, null), at(2026, 12, 12, 21, 0));
});

test("switched-off moments make no claim; saved moments of a wrong shape are left out", () => {
  assert.equal(dueAt(at(2026, 12, 12, 12), [{ ...time("x", 7, "Bureau"), on: false }], null), null);
  assert.deepEqual(normalizeMoments([{ id: "a", at: { kind: "time", minutes: 2000 }, profile: "p" }, { id: "b", at: { kind: "sunset", offset: -30 }, profile: "p", fadeMin: 500 }]), [
    { id: "b", at: { kind: "sunset", offset: -30 }, profile: "p", fadeMin: 120, on: true },
  ]);
});
