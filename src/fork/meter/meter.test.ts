import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Frames, Tally, eventName, featureOf, frameStats, ipcCommand, sourceOf, storeSite } from "./tally.ts";
import { commandFeature, commandModules, processCosts, rates, taskCosts, taskFeature, type RustReading } from "./rates.ts";
import { makeStore } from "../../lib/storeCore.ts";
import { storeWrites } from "./stores.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("a tally counts, sums and keeps the longest", () => {
  const t = new Tally();
  t.add("a", 2);
  t.add("a", 5);
  t.add("b");
  assert.deepEqual(t.read(), [
    { name: "a", count: 2, totalMs: 7, maxMs: 5 },
    { name: "b", count: 1, totalMs: 0, maxMs: 0 },
  ]);
});

test("frame times between two readings give their percentiles", () => {
  const f = new Frames();
  for (let i = 0; i < 90; i++) f.add(16.7);
  const before = f.read();
  for (let i = 0; i < 95; i++) f.add(16.7);
  for (let i = 0; i < 5; i++) f.add(40);
  assert.deepEqual(frameStats(before, f.read()), { count: 100, p50: 16, p95: 16, over20: 5 });
  f.add(500);
  assert.equal(frameStats(undefined, f.read()).count, 191);
  assert.deepEqual(frameStats(f.read(), f.read()), { count: 0, p50: 0, p95: 0, over20: 0 });
});

test("an IPC request is named after its command, other requests are not counted", () => {
  assert.equal(ipcCommand("http://ipc.localhost/media_play"), "media_play");
  assert.equal(ipcCommand("http://ipc.localhost/plugin%3Aevent%7Clisten"), "plugin:event|listen");
  assert.equal(ipcCommand("ipc://localhost/secret_has"), "secret_has");
  assert.equal(ipcCommand(new URL("http://ipc.localhost/a_b")), "a_b");
  assert.equal(ipcCommand("https://api.open-meteo.com/v1/forecast"), null);
  assert.equal(ipcCommand({ url: "http://ipc.localhost/x" }), null);
});

test("only an event's delivery is counted as an event", () => {
  assert.equal(eventName({ event: "media-changed", payload: {}, id: 3 }), "media-changed");
  assert.equal(eventName({ event: "x" }), null);
  assert.equal(eventName("media-changed"), null);
  assert.equal(eventName(null), null);
});

test("scripts and stores are named after their source file, and that after its feature", () => {
  assert.equal(sourceOf("http://localhost:1420/src/features/media/store.ts?t=1700"), "features/media/store.ts");
  assert.equal(sourceOf("    at Object.x (http://localhost:1420/src/notch/row/layout.ts:12:5)"), "notch/row/layout.ts");
  assert.equal(sourceOf("http://tauri.localhost/assets/index-3f2a.js"), "index-3f2a.js");
  assert.equal(sourceOf(undefined), null);
  assert.equal(featureOf("features/media/store.ts"), "media");
  assert.equal(featureOf("notch/row/layout.ts"), "notch");
  assert.equal(featureOf("main.tsx"), "main.tsx");
  const stack = [
    "Error",
    "    at countSets (http://localhost:1420/src/fork/meter/stores.ts:14:30)",
    "    at makeStore (http://localhost:1420/src/lib/storeCore.ts:82:3)",
    "    at createStore (http://localhost:1420/src/lib/store.ts:31:10)",
    "    at http://localhost:1420/src/features/clipboard/store.ts:20:24",
  ].join("\n");
  assert.equal(storeSite(stack), "features/clipboard/store.ts");
  assert.equal(storeSite(undefined), null);
});

test("every store counts its writes, without changing what it does", () => {
  const store = makeStore({ n: 0 }, null);
  store.set({ n: 1 });
  store.set((s) => ({ n: s.n + 1 }));
  assert.deepEqual(store.get(), { n: 2 });
  const writes = storeWrites().reduce((a, w) => a + w.count, 0);
  assert.ok(writes >= 2, `${writes}`);
});

type Thread = Omit<RustReading["threads"][number], "cycles">;
/** A reading counted by clock ticks only (no cycle rate), its threads' cycles at 1000 per ms of CPU. */
const reading = (atMs: number, threads: Thread[], cyclesPerMs = 0): RustReading => ({
  atMs,
  cores: 8,
  cyclesPerMs,
  threads: threads.map((t) => ({ ...t, cycles: t.cpuMs * 1000 })),
  processes: [
    {
      pid: 1,
      parent: 0,
      name: "Holmlet.exe",
      role: "app",
      cpuMs: threads.reduce((a, t) => a + t.cpuMs, 0),
      cycles: threads.reduce((a, t) => a + t.cpuMs * 1000, 0),
      wakeups: 0,
      threads: threads.length,
      privateWorkingSetKb: 0,
      workingSetKb: 0,
      privateKb: 0,
    },
  ],
  commands: [],
});

test("tasks cost CPU and wake-ups per second, threads of one name together", () => {
  const before = reading(1000, [
    { id: 1, name: "cursor", cpuMs: 100, wakeups: 1000 },
    { id: 2, name: "tokio-runtime-worker", cpuMs: 5, wakeups: 10 },
  ]);
  const after = reading(3000, [
    { id: 1, name: "cursor", cpuMs: 120, wakeups: 1120 },
    { id: 2, name: "tokio-runtime-worker", cpuMs: 6, wakeups: 14 },
    { id: 3, name: "tokio-runtime-worker", cpuMs: 1, wakeups: 2 },
    { id: 4, name: "", cpuMs: 0, wakeups: 0 },
  ]);
  const costs = taskCosts(before, after);
  assert.deepEqual(costs[0], { feature: "cursor", name: "cursor", threads: 1, cpuPercent: 1, wakeupsPerSecond: 60 });
  assert.deepEqual(costs[1], { feature: "tokio-runtime-worker", name: "tokio-runtime-worker", threads: 2, cpuPercent: 0.1, wakeupsPerSecond: 3 });
  assert.equal(costs[2].name, "unnamed");
  assert.ok(Math.abs(processCosts(before, after)[0].cpuPercent - 1.1) < 1e-9);
  assert.deepEqual(taskCosts(after, { ...after, atMs: 4000 }), [
    { feature: "cursor", name: "cursor", threads: 1, cpuPercent: 0, wakeupsPerSecond: 0 },
    { feature: "tokio-runtime-worker", name: "tokio-runtime-worker", threads: 2, cpuPercent: 0, wakeupsPerSecond: 0 },
    { feature: "unnamed", name: "unnamed", threads: 1, cpuPercent: 0, wakeupsPerSecond: 0 },
  ]);
  assert.deepEqual(taskCosts(after, after), []);
  // With the cycle rate known, CPU time comes from cycles: here 1000 per ms, as above, so the same costs.
  const byCycles = taskCosts({ ...before, cyclesPerMs: 1000 }, { ...after, cyclesPerMs: 1000 });
  assert.ok(Math.abs(byCycles[0].cpuPercent - 1) < 1e-9);
  const fast = taskCosts({ ...before, cyclesPerMs: 2000 }, { ...after, cyclesPerMs: 2000 });
  assert.ok(Math.abs(fast[0].cpuPercent - 0.5) < 1e-9);
  assert.equal(taskFeature("system-events.locks"), "system-events");
});

test("counted names become rates, and those that did not run are left out", () => {
  const before = [{ name: "a", count: 10, totalMs: 20, maxMs: 4 }];
  const after = [
    { name: "a", count: 14, totalMs: 28, maxMs: 4 },
    { name: "b", count: 2, totalMs: 1, maxMs: 1 },
    { name: "c", count: 0, totalMs: 0, maxMs: 0 },
  ];
  assert.deepEqual(rates(before, after, 2), [
    { name: "a", perSecond: 2, msPerSecond: 4, meanMs: 2, maxMs: 4 },
    { name: "b", perSecond: 1, msPerSecond: 0.5, meanMs: 0.5, maxMs: 1 },
  ]);
  assert.deepEqual(rates(after, after, 2), []);
});

test("commands are tied to their Rust module, from lib.rs's own list", () => {
  const modules = commandModules(read("../../../src-tauri/src/lib.rs"));
  assert.equal(modules.get("set_hit_rect"), "hit_test");
  assert.equal(modules.get("mic_mute"), "mic");
  // Listed for Windows (privacy::), Linux (linux::status::) and the Mac (native::): the shared module wins.
  assert.equal(modules.get("privacy_state"), "privacy");
  assert.equal(modules.get("system_stats"), "system");
  assert.ok(modules.size > 300, `${modules.size}`);
  assert.equal(commandFeature("set_hit_rect", modules), "hit_test");
  assert.equal(commandFeature("plugin:event|listen", modules), "tauri event");
  assert.equal(commandFeature("unknown_command", modules), "?");
});

test("the meter is plugged in: the command handler, the stores and every window's first import", () => {
  const lib = read("../../../src-tauri/src/lib.rs");
  assert.match(lib, /^pub mod fork;\r?$/m);
  assert.match(lib, /fork::meter::command\(invoke, commands\)/);
  assert.match(read("../../lib/storeCore.ts"), /countSets\(store, persist\?\.key\);\r?\n {2}return store;/);
  assert.match(read("../boot.ts"), /^import "\.\/meter\/start\.ts";\r?\nimport "\.\/leave\.ts";/m);
});

test("each background task started at launch runs under its name", () => {
  const tasks: [string, string][] = [
    ["hit_test.rs", "cursor"],
    ["display.rs", "foreground"],
    ["media.rs", "media"],
    ["clipboard.rs", "clipboard"],
    ["audio.rs", "audio"],
    ["sysevents.rs", "system-events"],
    ["brightness.rs", "brightness"],
    ["mirror.rs", "mirror"],
    ["notch_strip.rs", "notch-strip"],
    ["taskbar/mod.rs", "taskbar"],
  ];
  for (const [file, name] of tasks) {
    assert.ok(read(`../../../src-tauri/src/${file}`).includes(`crate::fork::meter::task("${name}");`), `${file}: ${name}`);
  }
});
