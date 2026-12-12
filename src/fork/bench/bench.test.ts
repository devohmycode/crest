import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BENCH_PORT, benchConfig, getPath, setPath, type TauriConfig } from "./config.ts";
import { appCost, compare, median, medians, pageCost, startCost, type BenchResult } from "./metrics.ts";
import type { RustReading } from "../meter/rates.ts";
import type { PageReading } from "../meter/page.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the measuring build opens the debugging port in every window, and changes nothing else in them", () => {
  const config = JSON.parse(read("../../../src-tauri/tauri.conf.json")) as TauriConfig;
  const bench = benchConfig(config);
  assert.equal(bench.app.windows.length, config.app.windows.length);
  for (const [i, w] of bench.app.windows.entries()) {
    const was = config.app.windows[i];
    assert.equal(w.additionalBrowserArgs, `${was.additionalBrowserArgs} --remote-debugging-port=${BENCH_PORT}`);
    assert.deepEqual({ ...w, additionalBrowserArgs: was.additionalBrowserArgs }, was);
  }
  // Every window of one WebView2 environment has to share its arguments.
  assert.equal(new Set(bench.app.windows.map((w) => w.additionalBrowserArgs)).size, 1);
  assert.equal(bench.build.beforeBuildCommand, "npm run build -- --mode bench");
});

test("settings change at a dotted path, copied along it", () => {
  const s = { taskbar: { enabled: false, autoHide: true }, setup: { done: false }, n: 1 };
  const next = setPath(s, "taskbar.enabled", true);
  assert.deepEqual(next, { taskbar: { enabled: true, autoHide: true }, setup: { done: false }, n: 1 });
  assert.notEqual(next.taskbar, s.taskbar);
  assert.equal(next.setup, s.setup);
  assert.equal(s.taskbar.enabled, false);
  assert.equal(getPath(next, "taskbar.enabled"), true);
  assert.equal(getPath(next, "taskbar.missing.deep"), undefined);
});

test("medians take each metric over the runs that have it", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), 0);
  assert.deepEqual(medians([{ a: 1, b: 10 }, { a: 3 }, { a: 2, b: 20 }]), { a: 2, b: 15 });
});

const process = (pid: number, role: string, cycles: number, wakeups: number, memoryKb: number) => ({
  pid,
  parent: 0,
  name: role === "app" ? "Holmlet.exe" : "msedgewebview2.exe",
  role,
  cpuMs: 0,
  cycles,
  wakeups,
  threads: 1,
  privateWorkingSetKb: memoryKb,
  workingSetKb: memoryKb,
  privateKb: memoryKb,
});

const rust = (atMs: number, appCycles: number, rendererCycles: number, cursor: number, commands: number): RustReading => ({
  atMs,
  cores: 8,
  cyclesPerMs: 1000,
  threads: [
    { id: 1, name: "cursor", cpuMs: 0, cycles: cursor, wakeups: cursor / 1000 },
    { id: 2, name: "", cpuMs: 0, cycles: 0, wakeups: 0 },
  ],
  processes: [process(1, "app", appCycles, 100, 20480), process(2, "renderer", rendererCycles, 50, 51200)],
  commands: [{ name: "set_hit_rect", count: commands, totalMs: 0, maxMs: 0 }],
});

test("the app's cost between two readings, in all, by role and by task", () => {
  // 10 s apart; 100 ms of the app's CPU (1 %), 50 ms of the renderer's (0.5 %), 20 ms of them on the cursor task.
  const run = appCost(rust(0, 0, 0, 0, 10), rust(10_000, 100_000, 50_000, 20_000, 30));
  assert.equal(run.cpuPercent, 1.5);
  assert.equal(run["cpuPercent.app"], 1);
  assert.equal(run["cpuPercent.renderer"], 0.5);
  assert.equal(run["task.cursor"], 0.2);
  assert.equal(run["task.unnamed"], 0);
  assert.equal(run["task.cursor.wakeupsPerSecond"], 2);
  assert.equal(run["task.unnamed.wakeupsPerSecond"], 0);
  assert.equal(run.memoryMb, 70);
  assert.equal(run["memoryMb.renderer"], 50);
  assert.equal(run.commandsPerSecond, 2);
  assert.equal(run.processes, 2);
  assert.deepEqual(appCost(rust(0, 0, 0, 0, 0), rust(0, 0, 0, 0, 0)), {});
  assert.deepEqual(startCost(rust(5_000, 100_000, 50_000, 0, 0)), {
    cpuMs: 150,
    memoryMb: 70,
    processes: 2,
    "memoryMb.app": 20,
    "memoryMb.renderer": 50,
  });
});

const page = (sentAt: number, frames: number[], invokes: number, longMs: number): PageReading => ({
  window: "notch",
  sentAt,
  invokes: [{ name: "set_hit_rect", count: invokes, totalMs: 0, maxMs: 0 }],
  events: [],
  longFrames: [{ name: "frame", count: 1, totalMs: longMs, maxMs: longMs }],
  scripts: [],
  frames,
  stores: [],
});

test("a page's cost between two readings", () => {
  const before = new Array<number>(101).fill(0);
  const after = [...before];
  after[16] = 18;
  after[33] = 2;
  const run = pageCost("notch", page(0, before, 4, 60), page(2_000, after, 10, 140));
  assert.deepEqual(run, {
    "notch.frames": 20,
    "notch.frames.p50": 16,
    "notch.frames.p95": 33,
    "notch.frames.over20": 2,
    "notch.longFrameMs": 80,
    "notch.invokesPerSecond": 3,
    "notch.eventsPerSecond": 0,
    "notch.storeWritesPerSecond": 0,
  });
  assert.equal(pageCost("notch", page(0, before, 0, 0), page(2_000, before, 0, 0))["notch.frames.p95"], undefined);
});

test("two benches compare metric by metric, key metrics first", () => {
  const result = (idleCpu: number, memory: number): BenchResult => ({
    schema: 1,
    date: "",
    app: { version: "", commit: "", build: "bench" },
    machine: { cpu: "", cores: 8, memoryGb: 16, windows: "" },
    runs: 5,
    scenarios: { idle: { median: { "task.cursor": 0.1, cpuPercent: idleCpu, memoryMb: memory }, runs: [] } },
  });
  const diff = compare(result(2, 100), result(2.1, 90));
  assert.deepEqual(
    diff.map((d) => [d.metric, d.percent, d.key]),
    [
      ["cpuPercent", 5, true],
      ["memoryMb", -10, true],
      ["task.cursor", 0, false],
    ],
  );
});

test("the bench is reachable from npm, and its hook loads only in the measuring build's notch window", () => {
  const scripts = (JSON.parse(read("../../../package.json")) as { scripts: Record<string, string> }).scripts;
  assert.equal(scripts.bench, "node scripts/bench/run.mjs");
  assert.equal(scripts["bench:build"], "node scripts/bench/build.mjs");
  assert.equal(scripts["bench:compare"], "node scripts/bench/compare.mjs");
  assert.match(read("../boot.ts"), /import\.meta\.env\.MODE === "bench" && windowKind === "notch"\) void import\("\.\/bench\/hook\.ts"\)/);
});

test("a result is judged against the reference and the budgets: regressions fail, known overruns do not", async () => {
  const { judge, floorOf } = await import("./budgets.ts");
  const budgets = {
    tolerancePercent: 10,
    floors: { cpuPercent: 0.03, "frames.p95": 1, wakeupsPerSecond: 10 },
    budgets: [
      { scenario: "idle", metric: "cpuPercent", max: 0.1 },
      { scenario: "notch-open-close", metric: "notch.frames.p95", max: 16.7 },
    ],
  };
  const result = (idleCpu: number, wakeups: number, p95: number): BenchResult => ({
    schema: 1,
    date: "",
    app: { version: "", commit: "", build: "bench" },
    machine: { cpu: "", cores: 8, memoryGb: 16, windows: "" },
    runs: 5,
    scenarios: {
      idle: { median: { cpuPercent: idleCpu, wakeupsPerSecond: wakeups, memoryMb: 60 }, runs: [] },
      "notch-open-close": { median: { cpuPercent: 40, "notch.frames.p95": p95 }, runs: [] },
    },
  });
  const reference = result(1.1, 125, 7);
  // The same: the idle budget is over, but already in the reference.
  const same = judge(result(1.12, 126, 7), reference, budgets);
  assert.equal(same.failed, false);
  assert.deepEqual(same.budgets.map((b) => [b.ok, b.known]), [[false, true], [true, false]]);
  // A poll every 5 ms: wake-ups up by 200 a second, CPU up by a fifth.
  const polled = judge(result(1.32, 325, 7), reference, budgets);
  assert.equal(polled.failed, true);
  assert.deepEqual(polled.regressions.map((r) => [r.metric, r.percent]), [["cpuPercent", 20], ["wakeupsPerSecond", 160]]);
  // A budget the reference met, now broken; and a change under the floor is noise.
  assert.equal(judge(result(1.1, 125, 18), reference, budgets).failed, true);
  assert.equal(judge(result(1.1, 125, 7.9), reference, budgets).failed, false);
  // Better beyond the tolerance is an improvement, never a failure.
  const better = judge(result(0.5, 60, 7), reference, budgets);
  assert.equal(better.failed, false);
  assert.equal(better.improvements.length, 2);
  assert.equal(floorOf("notch.frames.p95", budgets.floors), 1);
  assert.equal(floorOf("memoryMb", budgets.floors), 0);
});

test("the budgets file holds the three budgets the app aims for", () => {
  const file = JSON.parse(read("../../../scripts/bench/budgets.json")) as { budgets: { scenario: string; metric: string; max: number }[] };
  const max = (scenario: string, metric: string) => file.budgets.find((b) => b.scenario === scenario && b.metric === metric)?.max;
  assert.equal(max("idle", "cpuPercent"), 0.1);
  assert.equal(max("notch-open-close", "notch.frames.p95"), 16.7);
  assert.equal(max("cold-start", "readyMs"), 1000);
});
