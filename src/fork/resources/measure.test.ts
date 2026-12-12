import { test } from "node:test";
import assert from "node:assert/strict";
import { byCost, costs, formatPercent, keep, kindOf, now, ownProcesses, type Process, type ResourcesReading, type Source } from "./measure.ts";
import { FEATURE_IDS, SOURCES } from "./features.ts";

const RATE = 1000; // cycles per ms: 1000 cycles are 1 ms
const NONE = { cpuPercent: 0, wakeupsPerSecond: 0, memoryMb: 0 };

function proc(pid: number, parent: number, name: string, role: string, mb: number, ms = 0, wakeups = 0): Process {
  return { pid, parent, name, role, cpuMs: 0, cycles: ms * RATE, wakeups, threads: 1, privateWorkingSetKb: mb * 1024, workingSetKb: mb * 2048, privateKb: mb * 1024 };
}

function reading(atMs: number, processes: Process[], threads: { id: number; name: string; ms: number; wakeups: number }[], gpu: ResourcesReading["gpu"] = []): ResourcesReading {
  return {
    meter: {
      atMs,
      cores: 8,
      cyclesPerMs: RATE,
      threads: threads.map((t) => ({ id: t.id, name: t.name, cpuMs: 0, cycles: t.ms * RATE, wakeups: t.wakeups })),
      processes,
      commands: [],
    },
    gpu,
  };
}

const tree = (ms = 0) => [
  proc(10, 1, "Holmlet.exe", "app", 26, ms),
  proc(11, 10, "Holmlet.exe", "taskbar-guard", 3, ms / 10),
  proc(20, 10, "msedgewebview2.exe", "browser", 50, ms),
  proc(21, 20, "msedgewebview2.exe", "gpu-process", 120, ms),
  proc(22, 20, "msedgewebview2.exe", "renderer", 65, ms),
  proc(23, 20, "msedgewebview2.exe", "utility NetworkService", 12),
  proc(24, 20, "msedgewebview2.exe", "crashpad-handler", 3),
  proc(30, 10, "Pomelo.exe", "", 90, ms),
  proc(40, 10, "chrome.exe", "", 300, ms), // an app opened from the bar
  proc(41, 40, "msedgewebview2.exe", "browser", 40, ms), // and its own WebView2
];

test("only the app, its guards, its own WebView2 and Pomelo's wheel are the app's", () => {
  assert.deepEqual(ownProcesses(tree()).map((p) => p.pid).sort((a, b) => a - b), [10, 11, 20, 21, 22, 23, 24, 30]);
  assert.deepEqual(ownProcesses([proc(5, 1, "agy.exe", "", 1)]), []);
  assert.deepEqual(tree().slice(0, 8).map(kindOf), ["app", "guard", "browser", "gpu", "renderer", "network", "webview", "pomelo"]);
});

test("memory is summed by kind, CPU is a share of all cores, the GPU is the busiest engine kind", () => {
  const gpu = [
    { pid: 21, engines: [["3D", 3] as [string, number], ["Copy", 1] as [string, number]], dedicatedKb: 100 * 1024, sharedKb: 20 * 1024 },
    { pid: 22, engines: [["3D", 2] as [string, number]], dedicatedKb: 0, sharedKb: 4 * 1024 },
    { pid: 41, engines: [["3D", 50] as [string, number]], dedicatedKb: 900 * 1024, sharedKb: 0 }, // not the app's
  ];
  const a = reading(0, tree(0), []);
  const b = reading(10_000, tree(1000), [], gpu);
  const n = now(a, b);
  assert.equal(n.memoryMb, 26 + 3 + 50 + 120 + 65 + 12 + 3 + 90);
  assert.deepEqual(n.groups.map((g) => [g.kind, g.count, g.memoryMb]), [
    ["app", 1, 26],
    ["guard", 1, 3],
    ["browser", 1, 50],
    ["renderer", 1, 65],
    ["gpu", 1, 120],
    ["network", 1, 12],
    ["webview", 1, 3],
    ["pomelo", 1, 90],
  ]);
  // 1000 ms each for the app, browser, GPU process, renderer and Pomelo, 100 for the guard, over 10 s on 8 cores.
  assert.ok(Math.abs((n.cpuPercent ?? 0) - (5100 / (10_000 * 8)) * 100) < 1e-9);
  assert.equal(n.gpuPercent, 5);
  assert.equal(n.dedicatedMb, 100);
  assert.equal(n.sharedMb, 24);
  assert.equal(now(undefined, b).cpuPercent, null);
});

test("each feature costs its threads and its own processes, the rest goes to the notch and WebView2", () => {
  const threads = (k: number) => [
    { id: 1, name: "main", ms: 50 * k, wakeups: 100 * k },
    { id: 2, name: "taskbar", ms: 10 * k, wakeups: 20 * k },
    { id: 3, name: "taskbar.pins", ms: 5 * k, wakeups: 10 * k },
    { id: 4, name: "brightness", ms: 55 * k, wakeups: 74 * k },
    { id: 5, name: "audio", ms: 0, wakeups: 0 },
    { id: 6, name: "cursor", ms: 7 * k, wakeups: 216 * k },
  ];
  const a = reading(0, tree(0), threads(0));
  const b = reading(10_000, tree(1000), threads(1));
  const c = costs(a, b, SOURCES);
  // Threads: (10 + 5) ms over 10 s is 0.15 % of a core; the guard's 100 ms adds 1 %.
  assert.ok(Math.abs(c.features.bar.cpuPercent - 1.15) < 1e-9);
  assert.equal(c.features.bar.wakeupsPerSecond, 3);
  assert.equal(c.features.bar.memoryMb, 3);
  assert.ok(Math.abs(c.features.brightness.cpuPercent - 0.55) < 1e-9);
  assert.equal(c.features.pomelo.memoryMb, 90);
  assert.ok(Math.abs(c.features.pomelo.cpuPercent - 10) < 1e-9);
  assert.deepEqual(c.features.equalizer, NONE);
  assert.deepEqual(c.features.hideOsd, NONE);
  // The notch: main and cursor, and the app's memory.
  assert.ok(Math.abs(c.notch.cpuPercent - 0.57) < 1e-9);
  assert.equal(c.notch.wakeupsPerSecond, 31.6);
  assert.equal(c.notch.memoryMb, 26);
  // WebView2: browser, GPU process and renderer at 10 % each, and all its processes' memory.
  assert.ok(Math.abs(c.webview.cpuPercent - 30) < 1e-9);
  assert.equal(c.webview.memoryMb, 50 + 120 + 65 + 12 + 3);
  // Ranked: Pomelo, the bar, the brightness, then the ones at nothing.
  assert.deepEqual(byCost(FEATURE_IDS, (id) => c.features[id]).slice(0, 3), ["pomelo", "bar", "brightness"]);
  // With the brightness alert off, what its thread still does counts with the notch.
  const active: Record<string, Source> = { bar: SOURCES.bar, pomelo: SOURCES.pomelo };
  const off = costs(a, b, active);
  assert.ok(Math.abs(off.notch.cpuPercent - (0.57 + 0.55)) < 1e-9);
  assert.equal(off.features.brightness, undefined);
});

test("a thread that ended or started inside the span counts what it did there", () => {
  const a = reading(0, tree(), [{ id: 7, name: "genie", ms: 100, wakeups: 5 }]);
  const b = reading(2000, tree(), [{ id: 8, name: "genie", ms: 20, wakeups: 4 }]);
  const c = costs(a, b, SOURCES);
  assert.equal(c.features.genie.cpuPercent, 1);
  assert.equal(c.features.genie.wakeupsPerSecond, 2);
  assert.deepEqual(costs(a, a, SOURCES).features.genie, NONE);
});

test("the span keeps the readings of the last 10 s", () => {
  let history: ResourcesReading[] = [];
  for (const at of [0, 2000, 4000, 6000, 8000, 10_000, 12_000]) history = keep(history, reading(at, [], []));
  assert.deepEqual(history.map((r) => r.meter.atMs), [2000, 4000, 6000, 8000, 10_000, 12_000]);
});

test("percents keep two decimals under one", () => {
  assert.equal(formatPercent(0.547), "0.55 %");
  assert.equal(formatPercent(12.34), "12.3 %");
});
