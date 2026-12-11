import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OFF, drop, holdOptions, leaveOut } from "./disabled.ts";
import { TOOL_IDS, DEFAULT_OFF } from "../settings/tools.ts";
import { CLOSED_DEFAULTS, PART_IDS, normalizeClosed } from "../notch/row/parts.ts";
import { PRESETS, applyPreset, matchPreset } from "../features/setup/presets.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

// What Holmlet leaves out, plus a sample, so the test checks the way it leaves while the list is short: a tool of a preset (convert),
// one that is not (teleprompter), a part of the presets and the row (equalizer), one of the row and the bar (leetcode), a widget of the bar alone (revenue).
const tools = [...OFF.tools, "teleprompter", "convert"];
const parts = [...OFF.parts, "leetcode", "equalizer", "revenue"];
leaveOut({ tools, parts, options: {} });

// Read after leaveOut, as every window reads them after boot.ts.
const { TOOL_BUTTONS, normalizeTaskbar } = await import("../features/taskbar/model.ts");
const { addableTools, isWidget } = await import("../features/taskbar/widgets.ts");

test("a tool left out is in no list: the settings, the presets, the bar's buttons and Add tool", () => {
  for (const id of tools) {
    assert.ok(!(TOOL_IDS as readonly string[]).includes(id), id);
    assert.ok(!TOOL_BUTTONS.includes(id), id);
    for (const p of Object.values(PRESETS)) assert.ok(!p.tools.includes(id), id);
  }
  const all = TOOL_IDS.map((id) => ({ id, enabled: true }));
  const empty = { left: [], center: [], right: [] };
  for (const id of tools) assert.ok(!addableTools(empty, all).includes(id), id);
  // The bar drops a saved button of one.
  const bar = normalizeTaskbar({ zones: { left: ["tool:teleprompter", "tool:todos"], center: ["start"], right: ["tool:convert"] } });
  assert.ok(![...bar.zones.left, ...bar.zones.center, ...bar.zones.right].some((x) => tools.includes(x.replace(/^tool:/, ""))));
  assert.ok(bar.zones.left.includes("tool:todos"));
});

test("a part left out is in no list: the closed row, its defaults, the presets, the bar's widgets and its search", () => {
  for (const id of parts) {
    assert.ok(!(PART_IDS as readonly string[]).includes(id), id);
    assert.ok(!(CLOSED_DEFAULTS.order as readonly string[]).includes(id), id);
    assert.ok(!(id in CLOSED_DEFAULTS.parts), id);
    assert.ok(!isWidget(id), id);
    for (const p of Object.values(PRESETS)) assert.ok(!(p.parts as readonly string[]).includes(id), id);
  }
  // Saved settings that had them on load without them.
  const saved = normalizeClosed({ order: ["leetcode", "clock", "equalizer"], parts: { leetcode: true, equalizer: true, clock: true } });
  assert.deepEqual(saved.order.slice(0, 1), ["clock"]);
  assert.ok(!saved.order.some((id) => parts.includes(id)));
  assert.ok(!Object.keys(saved.parts).some((id) => parts.includes(id)));
  assert.deepEqual(normalizeClosed(undefined), CLOSED_DEFAULTS);
  const bar = normalizeTaskbar({ zones: { left: ["revenue", "leetcode"], center: ["start"], right: ["weather"] } });
  assert.deepEqual(bar.zones.left, []);
  assert.ok(bar.zones.right.includes("weather"));
});

test("a preset still matches once what it named is left out", () => {
  const fresh = {
    tools: TOOL_IDS.map((id) => ({ id, enabled: !DEFAULT_OFF.has(id) })),
    closed: CLOSED_DEFAULTS,
    music: { titleLyrics: false } as Parameters<typeof applyPreset>[0]["music"],
  };
  for (const id of ["music", "productivity", "ai"] as const) assert.equal(matchPreset(applyPreset(fresh, id, fresh)), id);
});

test("drop takes items out in place and keeps the others' order", () => {
  const list = ["a", "b", "c", "b", "d"] as const;
  drop(list, (x) => x === "b" || x === "d");
  assert.deepEqual(list, ["a", "c"]);
});

test("an option left out keeps its value, the rest of the settings unchanged", () => {
  const s = { productivity: { quotes: true, search: "web" }, theme: { hue: "blue" } };
  const held = holdOptions(s, { "productivity.quotes": false });
  assert.deepEqual(held, { productivity: { quotes: false, search: "web" }, theme: { hue: "blue" } });
  assert.equal(held.theme, s.theme);
  assert.equal(s.productivity.quotes, true);
  // Already held, or a path that leads nowhere: the very same object, so nothing is written.
  assert.equal(holdOptions(held, { "productivity.quotes": false }), held);
  assert.equal(holdOptions(s, { "nowhere.at.all": 1, "theme.hue.x": 2 }), s);
  assert.equal(holdOptions(s, {}), s);
});

test("every window that reads the settings leaves out first, and the tabs and the settings keep their lines", () => {
  for (const entry of ["../main.tsx", "../features/settings/window/main.tsx", "../features/taskbar/window/main.tsx", "../features/timer/window/main.tsx"]) {
    assert.match(read(entry), /^import "(\.\.\/)*(\.\/)?fork\/boot";/, entry);
  }
  assert.match(read("../notch/tabs.ts"), /\ndrop\(tabs, \(t\) => OFF\.tools\.includes\(t\.id\)\);/);
  assert.match(read("../settings/store.ts"), /\nsettings\.set\(holdOptions\);/);
});
