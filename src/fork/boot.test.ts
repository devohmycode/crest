import { test } from "node:test";
import assert from "node:assert/strict";

// Loaded as a window loads it, before anything else reads crest's lists: only dynamic imports here, which run in this order.
await import("./boot.ts");
const { OFF } = await import("./disabled.ts");
const { TOOL_IDS } = await import("../settings/tools.ts");
const { PART_IDS } = await import("../notch/row/parts.ts");
const { TOOL_BUTTONS, WIDGET_VARIANTS } = await import("../features/taskbar/model.ts");

test("boot.ts leaves out the tools and parts before the bar's model builds its lists from them", () => {
  for (const id of OFF.tools) {
    assert.ok(!(TOOL_IDS as readonly string[]).includes(id), id);
    assert.ok(!TOOL_BUTTONS.includes(id), id);
  }
  for (const id of OFF.parts) assert.ok(!(PART_IDS as readonly string[]).includes(id), id);
});

test("boot.ts leaves out the widgets' versions", () => {
  const all = WIDGET_VARIANTS as Record<string, readonly string[]>;
  for (const [id, versions] of Object.entries(OFF.variants)) for (const v of versions) assert.ok(!all[id].includes(v), `${id}: ${v}`);
});
