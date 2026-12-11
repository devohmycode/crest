import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OFF, drop, holdOptions, kept, leaveOut, leaveOutVariants } from "./disabled.ts";
import { TOOL_IDS, DEFAULT_OFF } from "../settings/tools.ts";
import { CLOSED_DEFAULTS, PART_IDS, normalizeClosed } from "../notch/row/parts.ts";
import { PRESETS, applyPreset, matchPreset } from "../features/setup/presets.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

// What Holmlet leaves out, plus a sample, so the test checks the way it leaves whatever the list holds: a tool of a preset (convert),
// one that is not (colour), a part of the presets and the row (equalizer), a widget of the bar alone (keepawake), a version of a widget (title's disc).
const tools = [...OFF.tools, "colour", "convert"];
const parts = [...OFF.parts, "equalizer", "keepawake"];
const variants = { ...OFF.variants, title: ["disc"] };
leaveOut({ tools, parts, options: {}, variants });

// Read after leaveOut, as every window reads them after boot.ts.
const { TOOL_BUTTONS, WIDGET_VARIANTS, normalizeTaskbar, variantOf } = await import("../features/taskbar/model.ts");
const { addableTools, isWidget, widgetChoices } = await import("../features/taskbar/widgets.ts");
leaveOutVariants(WIDGET_VARIANTS, { tools, parts, options: {}, variants });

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

test("a version left out is offered no more, and one saved draws the widget's first", () => {
  const all = WIDGET_VARIANTS as Record<string, readonly string[]>;
  for (const [id, versions] of Object.entries(variants)) {
    const widget = id as keyof typeof WIDGET_VARIANTS;
    for (const v of versions) {
      assert.ok(!all[id].includes(v), `${id}: ${v}`);
      assert.ok(!widgetChoices(widget, false).some((c) => c.variant === v), `${id}: ${v}`);
      assert.equal(variantOf({ [id]: v }, widget), all[id][0]);
      assert.ok(!Object.hasOwn(normalizeTaskbar({ variants: { [id]: v } }).variants, id), `${id}: ${v}`);
    }
    assert.ok(all[id].length > 0, id);
  }
});

test("settings saved with what is left out on load without it", () => {
  const closed = normalizeClosed({ order: [...OFF.parts, "clock"], parts: Object.fromEntries(OFF.parts.map((id) => [id, true])) });
  assert.ok(!closed.order.some((id) => OFF.parts.includes(id)));
  // Each option saved on, beside one that stays.
  const saved: Record<string, unknown> = { productivity: { search: "off" } };
  for (const path of Object.keys(OFF.options)) {
    const keys = path.split(".");
    let at = saved;
    for (const k of keys.slice(0, -1)) at = (at[k] ??= {}) as Record<string, unknown>;
    at[keys.at(-1)!] = "on";
  }
  const held = holdOptions(saved);
  assert.equal((held.productivity as Record<string, unknown>).search, "off");
  for (const [path, value] of Object.entries(OFF.options)) {
    assert.equal(path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], held), value, path);
    assert.equal(kept(path), false, path);
  }
  assert.equal(kept("productivity.search"), true);
});

test("every option left out names a setting, and the row of each is hidden", () => {
  const store = read("../settings/store.ts");
  for (const path of Object.keys(OFF.options)) {
    const key = path.split(".").at(-1)!;
    assert.match(store, new RegExp(`\\b${key}: `), path);
  }
  assert.ok(read("../features/water/WaterSettings.tsx").includes('kept("productivity.quotes") && ('));
});

test("Pomelo left out: not offered, and its crest:// link registered nowhere", () => {
  if (kept("pomelo.wheel")) return;
  assert.match(read("../features/pomelo/store.ts"), /export const pomeloOffered = .* && kept\("pomelo\.wheel"\);/);
  // Crest installed beside Holmlet keeps its own link: the installer registers the schemes listed here.
  const conf = JSON.parse(read("../../src-tauri/tauri.windows.conf.json"));
  assert.deepEqual(conf.plugins["deep-link"].desktop.schemes, []);
});

test("the settings sections crest shows without the tool's tab stay guarded", () => {
  const view = read("../features/settings/SettingsView.tsx");
  for (const [tool, section] of [["trading", "TradingSettings"], ["leetcode", "LeetcodeSettings"]]) {
    if (OFF.tools.includes(tool)) assert.ok(view.includes(`{findTab("${tool}") && <${section} />}`), section);
  }
  for (const [part, section] of [["revenue", "RevenueSettings"], ["cloudflare", "CloudflareSettings"]]) {
    if (OFF.parts.includes(part)) assert.ok(view.includes(`PART_IDS.includes("${part}") && <${section} />}`), section);
  }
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
