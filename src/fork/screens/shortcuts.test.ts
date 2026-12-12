import { test } from "node:test";
import assert from "node:assert/strict";
import { clashes, normalizeShortcuts, shortcutKeys, type ScreenShortcut } from "./shortcuts.ts";

const sc = (id: string, keys: string, extra: Partial<ScreenShortcut> = {}): ScreenShortcut => ({ id, keys, action: "up", target: "pointer", ...extra });

test("a shortcut that collides is flagged and left out; the earlier one keeps its keys", () => {
  const list = [sc("a", "Ctrl+Alt+Space"), sc("b", "Ctrl+Alt+F9"), sc("c", "Ctrl+Alt+F9")];
  const c = clashes(list, ["Ctrl+Alt+Space"]);
  assert.equal(c.get("a"), "");
  assert.equal(c.get("c"), "b");
  assert.equal(c.has("b"), false);
  assert.deepEqual(shortcutKeys(list, ["Ctrl+Alt+Space"], () => true), { b: "Ctrl+Alt+F9" });
});

test("a shortcut whose action is not allowed is not registered", () => {
  const list = [sc("i", "Ctrl+Alt+F10", { action: "input", input: 17 })];
  assert.deepEqual(shortcutKeys(list, [], (s) => s.action !== "input"), {});
});

test("saved shortcuts of a wrong shape are left out, and keys are written the one way", () => {
  const list = normalizeShortcuts([{ id: "a", keys: "alt+ctrl+KeyK", action: "profile", target: "group", profile: "p1" }, { id: "b", action: "fly" }, { id: "a", action: "up" }]);
  assert.deepEqual(list, [{ id: "a", keys: "Ctrl+Alt+KeyK", action: "profile", target: "group", profile: "p1" }]);
});
