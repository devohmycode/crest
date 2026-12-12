import { test } from "node:test";
import assert from "node:assert/strict";
import { PREFS_DEFAULTS, configOf, normalizePrefs, resetOwn, withoutProfile } from "./prefs.ts";

test("a new install leaves colour, inputs and power off on every screen", () => {
  const p = normalizePrefs({ screens: { a: { alias: "Gauche" }, b: { color: "yes", input: 1, power: true } } });
  assert.deepEqual([p.screens.a.color, p.screens.a.input, p.screens.a.power], [false, false, false]);
  assert.deepEqual([p.screens.b.color, p.screens.b.input, p.screens.b.power], [false, false, true]);
  assert.equal(p.wheel.on, false);
});

test("nothing saved gives the defaults; a broken value does not stop the rest", () => {
  assert.deepEqual(normalizePrefs(undefined), PREFS_DEFAULTS);
  const p = normalizePrefs({ delayMs: 7, mode: "offsets", excludedModels: ["X", "X", 3], automation: { holdMin: 15, moments: "x" } });
  assert.equal(p.delayMs, 2000);
  assert.equal(p.mode, "offsets");
  assert.deepEqual(p.excludedModels, ["X"]);
  assert.equal(p.automation.holdMin, 15);
  assert.deepEqual(p.automation.moments, []);
});

test("Rust receives each screen's permissions, the exclusion included", () => {
  const p = normalizePrefs({ screens: { a: { exclude: true }, b: { color: true, associated: true } }, excludedModels: ["BAD1"] });
  assert.deepEqual(configOf(p, true), {
    enabled: true,
    delayMs: 2000,
    trayWheel: true,
    permissions: { a: { exclude: true, color: false, input: false, power: false, associated: false }, b: { exclude: false, color: true, input: false, power: false, associated: true } },
    excludedModels: ["BAD1"],
  });
});

test("a deleted profile leaves nothing pointing at it", () => {
  const p = normalizePrefs({
    profiles: [{ id: "p1", name: "Jeu", screens: {} }],
    startup: "p1",
    automation: { theme: { dark: "p1" }, apps: [{ id: "r", exe: "Game.exe", profile: "p1" }], moments: [{ id: "m", at: { kind: "time", minutes: 60 }, profile: "p1" }] },
    shortcuts: [{ id: "s", keys: "Ctrl+Alt+F9", action: "profile", profile: "p1", target: "group" }],
  });
  assert.equal(p.automation.apps[0].exe, "game.exe");
  const q = withoutProfile(p, "p1");
  assert.deepEqual([q.profiles, q.startup, q.automation.theme.dark, q.automation.apps, q.automation.moments, q.shortcuts], [[], "", "", [], [], []]);
});

test("resetting a screen forgets its choices and its own shortcuts", () => {
  const p = normalizePrefs({ screens: { a: { alias: "TV", input: true } }, shortcuts: [{ id: "s", keys: "Ctrl+Alt+F9", action: "up", target: "screen:a" }] });
  const q = resetOwn(p, "a");
  assert.deepEqual([q.screens, q.shortcuts], [{}, []]);
});
