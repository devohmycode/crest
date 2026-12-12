import { test } from "node:test";
import assert from "node:assert/strict";
import { GROUP_EMPTY, afterProfile, echoes, members, normalizeGroup, nudge, place, position, propagate, relink } from "./link.ts";

const ids = ["a", "b"];

test("a screen out of the group stays settable and never drives it", () => {
  assert.deepEqual(members(["a", "b", "c"], ["c"]), ["a", "b"]);
  const p = propagate("same", GROUP_EMPTY, "c", 80, { a: 50, b: 50, c: 10 }, ["a", "b"]);
  assert.deepEqual(p.targets, {});
});

test("same: the others take the level set", () => {
  const p = propagate("same", GROUP_EMPTY, "b", 30, { a: 70, b: 70 }, ids);
  assert.deepEqual(p.targets, { a: 30 });
});

test("offsets: from 65 and 45, +10 gives 75 and 55", () => {
  const g = relink({ a: 65, b: 45 }, ids);
  const p = nudge("offsets", g, 10, { a: 65, b: 45 }, ids);
  assert.deepEqual(p.targets, { a: 75, b: 55 });
});

test("offsets: held at 100, the way back gives 65 and 45 again", () => {
  let g = relink({ a: 65, b: 45 }, ids);
  let p = nudge("offsets", g, 100, { a: 65, b: 45 }, ids);
  assert.deepEqual(p.targets, { a: 100, b: 100 });
  g = p.group;
  p = nudge("offsets", g, -55, p.targets, ids);
  assert.deepEqual(p.targets, { a: 65, b: 45 });
});

test("offsets: a slider on one member moves the other by as much, and back", () => {
  let g = relink({ a: 65, b: 45 }, ids);
  let p = propagate("offsets", g, "b", 100, { a: 65, b: 45 }, ids);
  assert.deepEqual(p.targets, { a: 100 });
  g = p.group;
  p = propagate("offsets", g, "b", 45, { a: 100, b: 100 }, ids);
  assert.deepEqual(p.targets, { a: 65 });
});

test("a profile that sets members apart leaves a 'same' group loose; offsets keep the new gap", () => {
  const loose = afterProfile("same", GROUP_EMPTY, { a: 65, b: 45 }, ids);
  assert.equal(loose.loose, true);
  assert.deepEqual(propagate("same", loose, "a", 80, { a: 65, b: 45 }, ids).targets, {});
  const kept = afterProfile("offsets", GROUP_EMPTY, { a: 65, b: 45 }, ids);
  assert.deepEqual(nudge("offsets", kept, 10, { a: 65, b: 45 }, ids).targets, { a: 75, b: 55 });
});

test("a member that joined later takes its current level as reference", () => {
  const g = relink({ a: 60 }, ["a"]);
  const p = propagate("offsets", g, "a", 70, { a: 60, b: 40 }, ids);
  assert.deepEqual(p.targets, { b: 50 });
});

test("a write the group made does not move it again when Rust reports it", () => {
  const e = echoes(3000);
  e.note("b", 55, 1000);
  assert.equal(e.spend("b", 55, 1500), true);
  assert.equal(e.spend("b", 55, 1600), false);
  e.note("b", 40, 2000);
  assert.equal(e.spend("b", 40, 6000), false);
});

test("the group's own slider moves every member, the gaps kept, and comes back", () => {
  const g = relink({ a: 65, b: 45 }, ids);
  assert.equal(position("offsets", g, { a: 65, b: 45 }, ids), 55);
  let p = place("offsets", g, 65, { a: 65, b: 45 }, ids);
  assert.deepEqual(p.targets, { a: 75, b: 55 });
  p = place("offsets", p.group, 100, p.targets, ids);
  assert.deepEqual(p.targets, { a: 100, b: 90 });
  assert.deepEqual(place("offsets", p.group, 55, p.targets, ids).targets, { a: 65, b: 45 });
  assert.deepEqual(place("same", GROUP_EMPTY, 30, {}, ids).targets, { a: 30, b: 30 });
  assert.equal(position("same", GROUP_EMPTY, { a: 30, b: 40 }, ids), 35);
});

test("a saved group of the wrong shape starts empty", () => {
  assert.deepEqual(normalizeGroup(null), GROUP_EMPTY);
  assert.deepEqual(normalizeGroup({ refs: { a: 140, b: "x" }, shift: 3, loose: 1 }), { refs: { a: 100 }, shift: 3, loose: false });
});
