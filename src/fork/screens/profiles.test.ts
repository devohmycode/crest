import { test } from "node:test";
import assert from "node:assert/strict";
import { absent, capture, createProfile, duplicate, move, normalizeProfiles, outcome, plan, retryable, setValue, type Profile } from "./profiles.ts";
import type { Screen } from "./types.ts";

const screen = (id: string, extra: Partial<Screen> = {}): Screen => ({ id, name: `\\\\.\\DISPLAY${id}`, model: "U2720Q", primary: id === "1", internal: false, ambiguous: false, blocked: false, rotation: 0, ...extra });

let n = 0;
const seq = () => (n++ % 997) / 997;

test("Desk, Game and Night survive a restart: saved and read back the same", () => {
  let list: Profile[] = [];
  for (const name of ["Bureau", "Jeu", "Nuit"]) list = [...list, createProfile(list, name, seq)];
  list = list.map((p, i) => capture(p, { "1": { brightness: 65 - i * 20 }, "2": { brightness: 45 - i * 20 } }, { screens: ["1", "2"], settings: ["brightness"] }));
  const again = normalizeProfiles(JSON.parse(JSON.stringify(list)));
  assert.deepEqual(again, list);
  assert.deepEqual(again[0].screens, { "1": { brightness: 65 }, "2": { brightness: 45 } });
});

test("editing Desk without the second monitor keeps its values", () => {
  let desk = capture(createProfile([], "Bureau", seq), { "1": { brightness: 65 }, "2": { brightness: 45 } }, { screens: ["1", "2"], settings: ["brightness"] });
  desk = capture(desk, { "1": { brightness: 70 } }, { screens: ["1"], settings: ["brightness"] });
  desk = setValue(desk, "1", "contrast", 50);
  assert.deepEqual(desk.screens, { "1": { brightness: 70, contrast: 50 }, "2": { brightness: 45 } });
});

test("reordering keeps every id, so shortcuts and rules keep their profile", () => {
  const list = ["A", "B", "C"].reduce<Profile[]>((l, name) => [...l, createProfile(l, name, seq)], []);
  const moved = move(list, list[2].id, -2);
  assert.deepEqual(moved.map((p) => p.name), ["C", "A", "B"]);
  assert.deepEqual(new Set(moved.map((p) => p.id)), new Set(list.map((p) => p.id)));
  const copy = duplicate(list, list[0].id, (s) => `${s} (2)`);
  assert.equal(copy.length, 4);
  assert.equal(copy[1].name, "A (2)");
  assert.notEqual(copy[1].id, list[0].id);
});

test("the plan writes present screens only, and the colour only where allowed", () => {
  const p: Profile = { id: "p1", name: "Bureau", version: 1, favorite: false, screens: { "1": { brightness: 65, color: 5 }, "2": { brightness: 45 }, "3": { brightness: 20 } } };
  const skipped: import("./profiles.ts").StepResult[] = [];
  const steps = plan(p, [screen("1"), screen("2")], { "1": { color: false } }, skipped);
  assert.deepEqual(skipped, [
    { screen: "1", setting: "color", value: 5, error: "denied" },
    { screen: "3", setting: "brightness", value: 20, error: "disconnected" },
  ]);
  assert.deepEqual(steps, [
    { screen: "1", setting: "brightness", value: 65 },
    { screen: "2", setting: "brightness", value: 45 },
  ]);
  assert.deepEqual(absent(p, [screen("1"), screen("2")]), ["3"]);
  assert.deepEqual(plan(p, [screen("1", { ambiguous: true }), screen("2", { blocked: true })], {}), []);
  assert.equal(plan(p, [screen("1")], { "1": { color: true } }).length, 2);
});

test("a screen not connected is said once, apart, not counted again among the failures", () => {
  const results = [
    { screen: "1", setting: "brightness" as const, value: 65, error: null },
    { screen: "2", setting: "brightness" as const, value: 45, error: "timeout" as const },
    { screen: "3", setting: "brightness" as const, value: 20, error: "disconnected" as const },
  ];
  const o = outcome(results, ["3"]);
  assert.equal(o.total, 2);
  assert.deepEqual(o.failed.map((r) => r.screen), ["2"]);
  assert.deepEqual(outcome(results, []).failed.map((r) => r.screen), ["2", "3"]);
});

test("only failures that may pass are tried again", () => {
  const r = retryable([
    { screen: "1", setting: "brightness", value: 65, error: "timeout" },
    { screen: "2", setting: "brightness", value: 45, error: null },
    { screen: "2", setting: "contrast", value: 45, error: "unsupported" },
  ]);
  assert.deepEqual(r, [{ screen: "1", setting: "brightness", value: 65 }]);
});

test("saved profiles of a newer version or a wrong shape are left out", () => {
  const list = normalizeProfiles([{ id: "a", name: "x", version: 9, screens: {} }, { id: "b", screens: { "1": { brightness: 300, input: 17 } } }, { id: "b" }, "x"]);
  assert.deepEqual(list, [{ id: "b", name: "", version: 1, screens: { "1": { brightness: 100 } }, favorite: false }]);
});
