// Turns two readings of the meter into what the panel shows: CPU and wake-ups per second for each task, calls and time per
// second for each command, event, script and store. Plain code, tested without a page.

import type { TallyRow } from "./tally.ts";

/** What src-tauri/src/fork/meter.rs `read` returns. */
export interface RustReading {
  atMs: number;
  cores: number;
  /** Cycles per millisecond at the processor's rated speed; 0 when unknown, and CPU time is then read by clock ticks. */
  cyclesPerMs: number;
  threads: { id: number; name: string; cpuMs: number; cycles: number; wakeups: number }[];
  processes: {
    pid: number;
    parent: number;
    name: string;
    /** "app", WebView2's "browser", "renderer", "gpu-process", "utility NetworkService"…, or empty for a tool the app runs. */
    role: string;
    cpuMs: number;
    cycles: number;
    wakeups: number;
    threads: number;
    privateWorkingSetKb: number;
    workingSetKb: number;
    privateKb: number;
  }[];
  commands: TallyRow[];
  /** The graphics processors, the economical one first: name and the LUID as "high,low". */
  gpus?: [string, string][];
}

/**
 * The CPU time between two counts, in ms: from cycles when the rate is known, exact over any span, else from the time Windows
 * charges by whole clock ticks (15.6 ms), which a light task's second rounds to 0 or 15.6.
 */
export function cpuSpent(before: { cpuMs: number; cycles: number } | undefined, after: { cpuMs: number; cycles: number }, cyclesPerMs: number): number {
  if (cyclesPerMs > 0) return Math.max(0, after.cycles - (before?.cycles ?? 0)) / cyclesPerMs;
  return Math.max(0, after.cpuMs - (before?.cpuMs ?? 0));
}

export interface TaskCost {
  feature: string;
  name: string;
  /** Threads under this name. */
  threads: number;
  /** CPU time as a share of one core, in percent. */
  cpuPercent: number;
  wakeupsPerSecond: number;
  /** A process's private working set at the later reading, in MB. */
  memoryMb?: number;
}

export interface Rate {
  name: string;
  perSecond: number;
  msPerSecond: number;
  meanMs: number;
  maxMs: number;
}

/** A task's feature: the part of its name before the first dot ("system-events.locks" → "system-events"). */
export function taskFeature(name: string): string {
  return name.split(".")[0];
}

/** The CPU time and wake-ups of each task between two readings. Threads share a row when they share a name. */
export function taskCosts(before: RustReading, after: RustReading): TaskCost[] {
  const seconds = (after.atMs - before.atMs) / 1000;
  if (seconds <= 0) return [];
  const previous = new Map(before.threads.map((t) => [t.id, t]));
  const byName = new Map<string, TaskCost>();
  for (const t of after.threads) {
    const p = previous.get(t.id);
    const cpu = cpuSpent(p, t, after.cyclesPerMs);
    const wakeups = Math.max(0, t.wakeups - (p?.wakeups ?? 0));
    const name = t.name || "unnamed";
    const row = byName.get(name) ?? { feature: taskFeature(name), name, threads: 0, cpuPercent: 0, wakeupsPerSecond: 0 };
    row.threads++;
    row.cpuPercent += (cpu / (seconds * 1000)) * 100;
    row.wakeupsPerSecond += wakeups / seconds;
    byName.set(name, row);
  }
  return [...byName.values()].sort((a, b) => b.cpuPercent - a.cpuPercent || b.wakeupsPerSecond - a.wakeupsPerSecond);
}

/** The same for each process the app runs in: its own, WebView2's and the tools it started. */
export function processCosts(before: RustReading, after: RustReading): TaskCost[] {
  const seconds = (after.atMs - before.atMs) / 1000;
  if (seconds <= 0) return [];
  const previous = new Map(before.processes.map((p) => [p.pid, p]));
  return after.processes
    .map((p) => {
      const was = previous.get(p.pid);
      return {
        feature: p.role || p.name,
        name: `${p.role || p.name} ${p.pid}`,
        threads: p.threads,
        cpuPercent: (cpuSpent(was, p, after.cyclesPerMs) / (seconds * 1000)) * 100,
        wakeupsPerSecond: Math.max(0, p.wakeups - (was?.wakeups ?? 0)) / seconds,
        memoryMb: p.privateWorkingSetKb / 1024,
      };
    })
    .sort((a, b) => b.cpuPercent - a.cpuPercent);
}

/** Calls per second and time per second of each counted name between two readings; names that did not run are left out. */
export function rates(before: readonly TallyRow[] | undefined, after: readonly TallyRow[], seconds: number): Rate[] {
  if (seconds <= 0) return [];
  const previous = new Map((before ?? []).map((r) => [r.name, r]));
  const out: Rate[] = [];
  for (const row of after) {
    const p = previous.get(row.name);
    const count = row.count - (p?.count ?? 0);
    if (count <= 0) continue;
    const ms = row.totalMs - (p?.totalMs ?? 0);
    out.push({ name: row.name, perSecond: count / seconds, msPerSecond: ms / seconds, meanMs: ms / count, maxMs: row.maxMs });
  }
  return out.sort((a, b) => b.msPerSecond - a.msPerSecond || b.perSecond - a.perSecond);
}

/** Each command's Rust module, from the command list in src-tauri/src/lib.rs (`media::media_play,` → media_play → media). */
export function commandModules(libRs: string): Map<string, string> {
  const start = libRs.indexOf("generate_handler![");
  const end = libRs.indexOf("];", start);
  const list = start < 0 ? "" : libRs.slice(start, end < 0 ? undefined : end);
  const modules = new Map<string, string>();
  // A command listed for Linux or the Mac too (`linux::privacy_state` beside `privacy::privacy_state`) keeps its shared module.
  const platform = (m: string | undefined) => m === "linux" || m === "macos";
  for (const [, module, command] of list.matchAll(/^\s*([a-z_][a-z0-9_]*)::(?:[a-z_][a-z0-9_]*::)*([a-z_][a-z0-9_]*),?\s*$/gm)) {
    const known = modules.get(command);
    if (!known || (platform(known) && !platform(module))) modules.set(command, module);
  }
  return modules;
}

/** The feature a command belongs to: its Rust module, or for a Tauri plugin's command the plugin ("plugin:event|listen" → event). */
export function commandFeature(name: string, modules: ReadonlyMap<string, string>): string {
  const plugin = /^plugin:([^|]+)\|/.exec(name);
  if (plugin) return `tauri ${plugin[1]}`;
  return modules.get(name) ?? "?";
}
