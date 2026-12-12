import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, hold, keyOf, writes, type Claim } from "./arbiter.ts";

const app: Claim = { source: "app", rule: "app:game.exe", profile: "Jeu", values: { "1": { brightness: 90 }, "2": { brightness: 80 } } };
const night: Claim = { source: "schedule", rule: "schedule:night", profile: "Nuit", values: { "1": { brightness: 20 }, "2": { brightness: 10, contrast: 40 } } };
const start: Claim = { source: "startup", rule: "startup", profile: "Bureau", values: { "1": { brightness: 65 }, "2": { brightness: 45 } } };

test("one rule wins per screen and setting, in priority order", () => {
  const { decisions } = decide([start, night, app], [], 0);
  assert.equal(decisions.get(keyOf("1", "brightness"))?.profile, "Jeu");
  assert.equal(decisions.get(keyOf("2", "contrast"))?.profile, "Nuit");
  assert.equal(decide([start, night], [], 0).decisions.get(keyOf("1", "brightness"))?.value, 20);
});

test("a manual change stays for the time chosen, then the rule in charge takes it back", () => {
  const holds = hold([], [night], "1", "brightness", 55, 1000, 15);
  assert.equal(decide([night], holds, 1000 + 14 * 60_000).decisions.get(keyOf("1", "brightness"))?.value, 55);
  const after = decide([night], holds, 1000 + 15 * 60_000);
  assert.equal(after.decisions.get(keyOf("1", "brightness"))?.value, 20);
  assert.equal(after.holds.length, 0);
});

test("a hold without a time ends when another rule takes charge, not before", () => {
  const holds = hold([], [night], "1", "brightness", 55, 0, 0);
  assert.equal(decide([night], holds, 10 ** 9).decisions.get(keyOf("1", "brightness"))?.source, "manual");
  assert.equal(decide([night, app], holds, 10).decisions.get(keyOf("1", "brightness"))?.profile, "Jeu");
});

test("a profile in charge does not write over a value the user just corrected", () => {
  const holds = hold([], [night], "2", "brightness", 70, 0, 30);
  const { decisions } = decide([night], holds, 60_000);
  const current = new Map([[keyOf("2", "brightness"), 70], [keyOf("1", "brightness"), 20]]);
  assert.deepEqual(writes(decisions, (k) => current.get(k), new Map()), [{ key: keyOf("2", "contrast"), value: 40 }]);
});

test("switched-off rules write nothing; a write already asked is not asked again", () => {
  assert.deepEqual(writes(decide([], [], 0).decisions, () => null, new Map()), []);
  const { decisions } = decide([start], [], 0);
  const asked = new Map([[keyOf("1", "brightness"), 65]]);
  assert.deepEqual(writes(decisions, () => 30, asked), [{ key: keyOf("2", "brightness"), value: 45 }]);
});
