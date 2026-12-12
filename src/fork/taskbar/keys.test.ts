import assert from "node:assert/strict";
import test from "node:test";
import { buttonAt, numberKey, type BarButton } from "../../features/taskbar/model.ts";

test("Win+2 toggles the second button in bar order", () => {
  const button = (id: number): BarButton => ({
    key: String(id), name: String(id), pin: null, pins: [],
    windows: [{ id, title: "", minimized: false, flashing: false }],
  });
  const second = buttonAt([button(17), button(42)], 2);
  assert.deepEqual(numberKey(second, "plain", null), { kind: "toggle", id: 42 });
});
