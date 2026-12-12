// Settings → Resources as Holmlet measures it (src-tauri/src/fork/resources.rs): the memory of each of the app's processes by
// role, the CPU and graphics processor as Task Manager counts them, and what each feature costs, from the meter's counts of
// the app's threads and processes between two readings. Plain code, tested without the app.

import { cpuSpent, type RustReading } from "../meter/rates.ts";

export type Process = RustReading["processes"][number];

/** One process's use of the graphics processors: engine kinds with their utilization in percent, and memory in KB. */
export interface GpuUse {
  pid: number;
  engines: [string, number][];
  dedicatedKb: number;
  sharedKb: number;
}

/** What `holmlet_resources` returns. */
export interface ResourcesReading {
  meter: RustReading;
  gpu: GpuUse[];
}

/** How long the figures cover: the newest reading against the oldest within this span. */
export const SPAN_MS = 10_000;

/** The readings to keep after `reading`: it and those within the span before it (a reading every 2 s keeps six). */
export function keep(history: readonly ResourcesReading[], reading: ResourcesReading): ResourcesReading[] {
  return [...history, reading].filter((r) => r.meter.atMs <= reading.meter.atMs && reading.meter.atMs - r.meter.atMs <= SPAN_MS + 1000);
}

/** Executables that belong to the app below its own: WebView2's and the Pomelo wheel's. */
const HELPERS = new Set(["msedgewebview2.exe", "pomelo.exe"]);

/**
 * The app's processes, as Task Manager groups them: its own, and below it only processes named as its own exe (the guards),
 * WebView2's or Pomelo's. An app opened from the bar is a child too and does not count, nor anything it starts.
 */
export function ownProcesses(processes: readonly Process[]): Process[] {
  const app = processes.find((p) => p.role === "app");
  if (!app) return [];
  const names = new Set([app.name.toLowerCase(), ...HELPERS]);
  const found = [app];
  for (let i = 0; i < found.length; i++) {
    for (const p of processes) {
      if (p.parent === found[i].pid && names.has(p.name.toLowerCase()) && !found.includes(p)) found.push(p);
    }
  }
  return found;
}

export type ProcessKind = "app" | "guard" | "browser" | "renderer" | "gpu" | "network" | "storage" | "webview" | "pomelo";

/** The order the memory rows show in. */
export const PROCESS_KINDS: readonly ProcessKind[] = ["app", "guard", "browser", "renderer", "gpu", "network", "storage", "webview", "pomelo"];

/** What one of the app's processes is: the app, a guard (the app's exe again), WebView2's by role, or the Pomelo wheel. */
export function kindOf(p: Process): ProcessKind {
  const name = p.name.toLowerCase();
  if (p.role === "app") return "app";
  if (name === "pomelo.exe") return "pomelo";
  if (name !== "msedgewebview2.exe") return "guard";
  switch (p.role) {
    case "browser":
      return "browser";
    case "renderer":
      return "renderer";
    case "gpu-process":
      return "gpu";
    case "utility NetworkService":
      return "network";
    case "utility StorageService":
      return "storage";
    default:
      return "webview";
  }
}

export interface ProcessGroup {
  kind: ProcessKind;
  count: number;
  memoryMb: number;
}

export interface Now {
  /** Private working set of all the app's processes, Task Manager's Memory column. */
  memoryMb: number;
  /** Share of all cores over the span; null until there are two readings. */
  cpuPercent: number | null;
  /** The busiest engine kind, summed over the app's processes, as Task Manager's GPU column. */
  gpuPercent: number;
  dedicatedMb: number;
  sharedMb: number;
  /** Memory by kind of process, in `PROCESS_KINDS` order, the kinds the app runs now. */
  groups: ProcessGroup[];
}

const KB_PER_MB = 1024;

const secondsBetween = (before: ResourcesReading, after: ResourcesReading) => (after.meter.atMs - before.meter.atMs) / 1000;

/** The app as Task Manager shows it: memory now, CPU over the span from `before`, graphics processor now. */
export function now(before: ResourcesReading | undefined, after: ResourcesReading): Now {
  const own = ownProcesses(after.meter.processes);
  const groups = PROCESS_KINDS.map((kind) => {
    const of = own.filter((p) => kindOf(p) === kind);
    return { kind, count: of.length, memoryMb: of.reduce((n, p) => n + p.privateWorkingSetKb, 0) / KB_PER_MB };
  }).filter((g) => g.count > 0);

  let cpuPercent: number | null = null;
  const seconds = before ? secondsBetween(before, after) : 0;
  if (before && seconds > 0) {
    const previous = new Map(before.meter.processes.map((p) => [p.pid, p]));
    const ms = own.reduce((n, p) => n + cpuSpent(previous.get(p.pid), p, after.meter.cyclesPerMs), 0);
    cpuPercent = Math.min(100, (ms / (seconds * 1000 * Math.max(1, after.meter.cores))) * 100);
  }

  const pids = new Set(own.map((p) => p.pid));
  const kinds = new Map<string, number>();
  let dedicatedKb = 0;
  let sharedKb = 0;
  for (const use of after.gpu) {
    if (!pids.has(use.pid)) continue;
    for (const [kind, percent] of use.engines) kinds.set(kind, (kinds.get(kind) ?? 0) + percent);
    dedicatedKb += use.dedicatedKb;
    sharedKb += use.sharedKb;
  }
  return {
    memoryMb: groups.reduce((n, g) => n + g.memoryMb, 0),
    cpuPercent,
    gpuPercent: Math.min(100, Math.max(0, ...kinds.values())),
    dedicatedMb: dedicatedKb / KB_PER_MB,
    sharedMb: sharedKb / KB_PER_MB,
    groups,
  };
}

/**
 * Where a feature's work is counted: threads of the app's process by the name their task gives them (src-tauri meter.rs `task`;
 * "taskbar.*" is every name below "taskbar."), and processes of its own, by role ("taskbar-guard") or executable ("pomelo.exe").
 * What its windows draw is WebView2's: Windows cannot tell which of WebView2's page processes shows which window.
 */
export interface Source {
  threads?: readonly string[];
  processes?: readonly string[];
}

export interface Cost {
  /** Share of one core, in percent. */
  cpuPercent: number;
  wakeupsPerSecond: number;
  /** Memory of the feature's own processes; for the rest of the app, of its process or WebView2's. */
  memoryMb: number;
}

export interface Costs<Id extends string> {
  features: Record<Id, Cost>;
  /** What no feature claims in the app's process: the notch, the window rules, the system events… */
  notch: Cost;
  /** WebView2's processes: the pages of every window, and what they draw. */
  webview: Cost;
}

const zero = (): Cost => ({ cpuPercent: 0, wakeupsPerSecond: 0, memoryMb: 0 });

const threadOf = (patterns: readonly string[] | undefined, name: string) =>
  !!patterns?.some((p) => (p.endsWith(".*") ? name.startsWith(p.slice(0, -1)) : name === p));

const processOf = (patterns: readonly string[] | undefined, p: Process) => !!patterns?.some((x) => x === p.role || x === p.name.toLowerCase());

/** What each feature, the rest of the app's process and WebView2 cost between two readings; a thread or process goes to the first feature that claims it. */
export function costs<Id extends string>(before: ResourcesReading, after: ResourcesReading, sources: Record<Id, Source>): Costs<Id> {
  const ids = Object.keys(sources) as Id[];
  const features = Object.fromEntries(ids.map((id) => [id, zero()])) as Record<Id, Cost>;
  const notch = zero();
  const webview = zero();
  const seconds = secondsBetween(before, after);
  if (seconds <= 0) return { features, notch, webview };
  const rate = after.meter.cyclesPerMs;
  const add = (cost: Cost, ms: number, wakeups: number) => {
    cost.cpuPercent += (ms / (seconds * 1000)) * 100;
    cost.wakeupsPerSecond += Math.max(0, wakeups) / seconds;
  };

  const previousThreads = new Map(before.meter.threads.map((t) => [t.id, t]));
  for (const t of after.meter.threads) {
    const was = previousThreads.get(t.id);
    const id = ids.find((f) => threadOf(sources[f].threads, t.name));
    add(id ? features[id] : notch, cpuSpent(was, t, rate), t.wakeups - (was?.wakeups ?? 0));
  }

  const previousProcesses = new Map(before.meter.processes.map((p) => [p.pid, p]));
  for (const p of ownProcesses(after.meter.processes)) {
    const memoryMb = p.privateWorkingSetKb / KB_PER_MB;
    // The app's own process is counted by its threads above.
    if (p.role === "app") {
      notch.memoryMb += memoryMb;
      continue;
    }
    const was = previousProcesses.get(p.pid);
    const id = ids.find((f) => processOf(sources[f].processes, p));
    const cost = id ? features[id] : p.name.toLowerCase() === "msedgewebview2.exe" ? webview : notch;
    add(cost, cpuSpent(was, p, rate), p.wakeups - (was?.wakeups ?? 0));
    cost.memoryMb += memoryMb;
  }
  return { features, notch, webview };
}

/** Rows by cost: CPU first, then wake-ups, then memory. */
export function byCost<T>(rows: readonly T[], cost: (row: T) => Cost): T[] {
  return [...rows].sort((a, b) => {
    const x = cost(a);
    const y = cost(b);
    return y.cpuPercent - x.cpuPercent || y.wakeupsPerSecond - x.wakeupsPerSecond || y.memoryMb - x.memoryMb;
  });
}

export const formatMb = (mb: number) => `${Math.round(mb)} MB`;

/** Percent with two decimals under 1, one above: what a light task costs still shows. */
export const formatPercent = (p: number) => `${p < 1 ? p.toFixed(2) : p.toFixed(1)} %`;

export const formatRate = (n: number) => (n < 10 ? n.toFixed(1) : String(Math.round(n)));
