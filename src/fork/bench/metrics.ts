// What the bench (scripts/bench/run.mjs) records for each scenario run, from two readings of the meter, and how two benches
// compare. Plain code: the pilot runs it under Node, and the tests check it.

import type { RustReading } from "../meter/rates.ts";
import type { PageReading } from "../meter/page.ts";
import { frameStats } from "../meter/tally.ts";

/** One run of a scenario: flat metric names ("cpuPercent", "memoryMb.renderer", "notch.frames.p95"…) and their values. */
export type Run = Record<string, number>;

export interface ScenarioResult {
  /** The median of each metric over the runs. */
  median: Run;
  runs: Run[];
  /** What the scenario checked or could not do (no media session seen, no taskbar page…). */
  notes?: string[];
}

export interface BenchResult {
  schema: 1;
  date: string;
  app: { version: string; commit: string; build: string };
  machine: { cpu: string; cores: number; memoryGb: number; windows: string };
  /** The graphics processor asked for (HOLMLET_GPU), those of the PC and those WebView2's GPU process opened. */
  gpu?: { asked: string; processors: string[]; used: string[] };
  runs: number;
  scenarios: Record<string, ScenarioResult>;
}

export function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The median of each metric over the runs; a metric missing from a run counts only where it is present. */
export function medians(runs: readonly Run[]): Run {
  const names = new Set(runs.flatMap((r) => Object.keys(r)));
  const out: Run = {};
  for (const name of [...names].sort()) out[name] = round(median(runs.flatMap((r) => (name in r ? [r[name]] : []))));
  return out;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

const cpuOf = (before: { cpuMs: number; cycles: number } | undefined, after: { cpuMs: number; cycles: number }, cyclesPerMs: number) =>
  cyclesPerMs > 0 ? Math.max(0, after.cycles - (before?.cycles ?? 0)) / cyclesPerMs : Math.max(0, after.cpuMs - (before?.cpuMs ?? 0));

/**
 * The app's cost between two readings: CPU as a share of one core and wake-ups per second, in all and by process role
 * (WebView2's renderer, GPU process…) and by named task, with each role's memory at the later reading.
 */
export function appCost(before: RustReading, after: RustReading): Run {
  const seconds = (after.atMs - before.atMs) / 1000;
  const run: Run = {};
  if (seconds <= 0) return run;
  const pct = (ms: number) => (ms / (seconds * 1000)) * 100;
  const previous = new Map(before.processes.map((p) => [p.pid, p]));
  let cpu = 0;
  let wakeups = 0;
  const byRole = new Map<string, { cpu: number; memory: number }>();
  for (const p of after.processes) {
    const was = previous.get(p.pid);
    const ms = cpuOf(was, p, after.cyclesPerMs);
    cpu += ms;
    wakeups += Math.max(0, p.wakeups - (was?.wakeups ?? 0));
    const role = p.role || "tool";
    const sum = byRole.get(role) ?? { cpu: 0, memory: 0 };
    sum.cpu += ms;
    sum.memory += p.privateWorkingSetKb / 1024;
    byRole.set(role, sum);
  }
  run.cpuPercent = pct(cpu);
  run.wakeupsPerSecond = wakeups / seconds;
  run.memoryMb = [...byRole.values()].reduce((a, r) => a + r.memory, 0);
  run.processes = after.processes.length;
  for (const [role, sum] of byRole) {
    run[`cpuPercent.${role}`] = pct(sum.cpu);
    run[`memoryMb.${role}`] = sum.memory;
  }
  const threads = new Map(before.threads.map((t) => [t.id, t]));
  const byTask = new Map<string, { cpu: number; wakeups: number }>();
  for (const t of after.threads) {
    const name = t.name || "unnamed";
    const was = threads.get(t.id);
    const sum = byTask.get(name) ?? { cpu: 0, wakeups: 0 };
    sum.cpu += cpuOf(was, t, after.cyclesPerMs);
    sum.wakeups += Math.max(0, t.wakeups - (was?.wakeups ?? 0));
    byTask.set(name, sum);
  }
  for (const [name, sum] of byTask) {
    run[`task.${name}`] = pct(sum.cpu);
    run[`task.${name}.wakeupsPerSecond`] = sum.wakeups / seconds;
  }
  const calls = after.commands.reduce((a, c) => a + c.count, 0) - before.commands.reduce((a, c) => a + c.count, 0);
  run.commandsPerSecond = Math.max(0, calls) / seconds;
  for (const key of Object.keys(run)) run[key] = round(run[key]);
  return run;
}

/** What the app used from its start to a reading: CPU time in ms and memory, by the same roles. */
export function startCost(reading: RustReading): Run {
  const run: Run = {};
  let cpu = 0;
  let memory = 0;
  for (const p of reading.processes) {
    cpu += cpuOf(undefined, p, reading.cyclesPerMs);
    memory += p.privateWorkingSetKb / 1024;
    const role = p.role || "tool";
    run[`memoryMb.${role}`] = round((run[`memoryMb.${role}`] ?? 0) + p.privateWorkingSetKb / 1024);
  }
  run.cpuMs = round(cpu);
  run.memoryMb = round(memory);
  run.processes = reading.processes.length;
  return run;
}

/** A page's cost between two readings, under a prefix ("notch", "taskbar"): frames, long frames, calls, events, store writes. */
export function pageCost(prefix: string, before: PageReading, after: PageReading): Run {
  const seconds = (after.sentAt - before.sentAt) / 1000;
  const run: Run = {};
  if (seconds <= 0) return run;
  const count = (rows: { count: number }[]) => rows.reduce((a, r) => a + r.count, 0);
  const total = (rows: { totalMs: number }[]) => rows.reduce((a, r) => a + r.totalMs, 0);
  const f = frameStats(before.frames, after.frames);
  run[`${prefix}.frames`] = f.count;
  if (f.count) {
    run[`${prefix}.frames.p50`] = f.p50;
    run[`${prefix}.frames.p95`] = f.p95;
    run[`${prefix}.frames.over20`] = f.over20;
  }
  run[`${prefix}.longFrameMs`] = round(total(after.longFrames) - total(before.longFrames));
  run[`${prefix}.invokesPerSecond`] = round((count(after.invokes) - count(before.invokes)) / seconds);
  run[`${prefix}.eventsPerSecond`] = round((count(after.events) - count(before.events)) / seconds);
  run[`${prefix}.storeWritesPerSecond`] = round((count(after.stores) - count(before.stores)) / seconds);
  return run;
}

/** The metrics that decide whether two benches agree, by scenario (the others are shown, not judged). */
export const KEY_METRICS: Record<string, string[]> = {
  "cold-start": ["readyMs", "cpuMs", "memoryMb"],
  idle: ["cpuPercent", "wakeupsPerSecond", "memoryMb"],
  "notch-open-close": ["cpuPercent", "notch.frames.p95"],
  "tool-switch": ["cpuPercent", "notch.frames.p95"],
  music: ["cpuPercent", "memoryMb"],
  "taskbar-30": ["cpuPercent", "memoryMb"],
};

export interface Difference {
  scenario: string;
  metric: string;
  before: number;
  after: number;
  /** after against before, in percent (0 when both are 0). */
  percent: number;
  key: boolean;
}

/** Every metric two benches share, with its change; key metrics first in each scenario. */
export function compare(before: BenchResult, after: BenchResult): Difference[] {
  const out: Difference[] = [];
  for (const [scenario, b] of Object.entries(after.scenarios)) {
    const a = before.scenarios[scenario];
    if (!a) continue;
    const keys = KEY_METRICS[scenario] ?? [];
    const names = Object.keys(b.median).filter((m) => m in a.median);
    names.sort((x, y) => Number(keys.includes(y)) - Number(keys.includes(x)) || x.localeCompare(y));
    for (const metric of names) {
      const x = a.median[metric];
      const y = b.median[metric];
      const percent = x === 0 ? (y === 0 ? 0 : 100) : ((y - x) / Math.abs(x)) * 100;
      out.push({ scenario, metric, before: x, after: y, percent: round(percent), key: keys.includes(metric) });
    }
  }
  return out;
}
