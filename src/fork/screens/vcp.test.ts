import { test } from "node:test";
import assert from "node:assert/strict";
import { choiceAllowed, choiceName, normalizeChoices, powersOff } from "./vcp.ts";

const tr = (s: string) => `[${s}]`;

test("malformed capabilities from Rust keep only whole VCP values of the known settings", () => {
  assert.deepEqual(normalizeChoices({ color: [5, 5, 6.5, -1, 300, "x"], input: "17", power: [1, 4], gamma: [1] }), { color: [5], power: [1, 4] });
  assert.deepEqual(normalizeChoices(null), {});
  assert.deepEqual(normalizeChoices([1, 2]), {});
});

test("only a value the monitor offered may be sent", () => {
  assert.equal(choiceAllowed(17, [15, 17]), true);
  assert.equal(choiceAllowed(18, [15, 17]), false);
  assert.equal(choiceAllowed(17, undefined), false);
});

test("a value's name: the screen's label, the global one, the usual name, or its code", () => {
  const labels = { global: { input: { "17": "PC" } }, own: { input: { "15": "Laptop" } } };
  assert.equal(choiceName("input", 15, labels, tr), "Laptop");
  assert.equal(choiceName("input", 17, labels, tr), "PC");
  assert.equal(choiceName("input", 18, labels, tr), "HDMI 2");
  assert.equal(choiceName("color", 2, labels, tr), "[Nativ]");
  assert.equal(choiceName("color", 200, labels, tr), "0xC8");
});

test("every power mode past On switches the picture off and asks first", () => {
  assert.deepEqual([1, 2, 4, 5].map(powersOff), [false, true, true, true]);
});
