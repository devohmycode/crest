// The measuring panel, in a development build's settings window only (boot.ts loads it there): Ctrl+Shift+M shows or hides it.
// While it shows, it reads the meter every second, Rust's (`holmlet_meter`) and every window's (through localStorage, page.ts),
// and shows what each task, command, event, script and store cost in that second. Closed, it reads nothing.

import { invoke } from "@tauri-apps/api/core";
import libRs from "../../../src-tauri/src/lib.rs?raw";
import { ASK, REPORT, readPage, type PageReading } from "./page.ts";
import { commandFeature, commandModules, processCosts, rates, taskCosts, type Rate, type RustReading, type TaskCost } from "./rates.ts";
import { featureOf, frameStats } from "./tally.ts";

const EVERY_MS = 1000;
/** A window's report older than this is from a window that is gone. */
const STALE_MS = 5000;
const OPEN_KEY = "holmlet-meter:open";

const modules = commandModules(libRs);
let box: HTMLDivElement | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let lastRust: RustReading | null = null;
const lastPages = new Map<string, PageReading>();

function escape(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
}

const num = (n: number, digits = 1) => (n >= 100 ? n.toFixed(0) : n.toFixed(digits));

function table(title: string, head: string[], rows: string[][]): string {
  if (!rows.length) return "";
  const th = head.map((h, i) => `<th style="text-align:${i ? "right" : "left"};font-weight:600;opacity:.7;padding:1px 4px">${escape(h)}</th>`).join("");
  const body = rows
    .map((r) => `<tr>${r.map((c, i) => `<td style="text-align:${i ? "right" : "left"};padding:1px 4px;white-space:nowrap">${c}</td>`).join("")}</tr>`)
    .join("");
  return `<div style="margin-top:8px;font-weight:700">${escape(title)}</div><table style="width:100%;border-collapse:collapse">${th ? `<tr>${th}</tr>` : ""}${body}</table>`;
}

const tag = (feature: string) => `<span style="opacity:.55">${escape(feature)}</span> `;

function tasks(costs: TaskCost[], limit: number): string[][] {
  return costs
    .filter((c) => c.cpuPercent >= 0.005 || c.wakeupsPerSecond >= 0.5)
    .slice(0, limit)
    .map((c) => [
      `${escape(c.name)}${c.threads > 1 ? ` <span style="opacity:.55">×${c.threads}</span>` : ""}`,
      num(c.cpuPercent, 2),
      num(c.wakeupsPerSecond, 0),
    ]);
}

/** Every other window's latest report, and this window's own reading. */
function pages(): PageReading[] {
  const now = Date.now();
  const all: PageReading[] = [readPage()];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(REPORT)) continue;
    try {
      const page = JSON.parse(localStorage.getItem(key) ?? "") as PageReading;
      if (now - page.sentAt > STALE_MS) localStorage.removeItem(key);
      else if (page.window !== all[0].window) all.push(page);
    } catch {
      localStorage.removeItem(key);
    }
  }
  return all;
}

async function refresh() {
  if (!box) return;
  let rust: RustReading | null = null;
  try {
    rust = await invoke<RustReading>("holmlet_meter");
  } catch {
    // Outside the app (the page in a browser): the page's own counters only.
  }
  try {
    localStorage.setItem(ASK, String(Date.now()));
  } catch {
    // No storage: other windows cannot be asked.
  }
  const parts: string[] = [];
  const invokesByCommand = new Map<string, Rate>();
  const pageRows: Record<"events" | "scripts" | "frames" | "stores", string[][]> = { events: [], scripts: [], frames: [], stores: [] };
  for (const page of pages()) {
    const before = lastPages.get(page.window);
    lastPages.set(page.window, page);
    if (!before) continue;
    const seconds = (page.sentAt - before.sentAt) / 1000;
    if (seconds <= 0) continue;
    const w = escape(page.window);
    for (const r of rates(before.invokes, page.invokes, seconds)) {
      const sum = invokesByCommand.get(r.name);
      invokesByCommand.set(r.name, sum ? { ...sum, perSecond: sum.perSecond + r.perSecond, msPerSecond: sum.msPerSecond + r.msPerSecond, meanMs: (sum.msPerSecond + r.msPerSecond) / (sum.perSecond + r.perSecond) } : r);
    }
    for (const r of rates(before.events, page.events, seconds)) pageRows.events.push([`${w} · ${escape(r.name)}`, num(r.perSecond), num(r.msPerSecond, 2)]);
    for (const r of rates(before.scripts, page.scripts, seconds)) pageRows.scripts.push([`${w} · ${tag(featureOf(r.name))}${escape(r.name)}`, num(r.msPerSecond)]);
    for (const r of rates(before.longFrames, page.longFrames, seconds)) pageRows.scripts.push([`${w} · long ${escape(r.name)}s`, num(r.msPerSecond)]);
    const f = frameStats(before.frames, page.frames);
    if (f.count) pageRows.frames.push([w, String(f.count), String(f.p50), String(f.p95), String(f.over20)]);
    const stores = rates(
      before.stores.map((s) => ({ name: s.name, count: s.count, totalMs: 0, maxMs: 0 })),
      page.stores.map((s) => ({ name: s.name, count: s.count, totalMs: 0, maxMs: 0 })),
      seconds,
    );
    for (const r of stores) pageRows.stores.push([`${w} · ${tag(featureOf(r.name))}${escape(r.name)}`, num(r.perSecond)]);
  }

  if (rust && lastRust) {
    const seconds = (rust.atMs - lastRust.atMs) / 1000;
    const own = processCosts(lastRust, rust);
    const total = own.reduce((a, p) => a + p.cpuPercent, 0);
    parts.push(`<div style="opacity:.7">Whole app: ${num(total, 2)} % of one core (${rust.cores} cores)</div>`);
    parts.push(table("Tasks (threads of the app)", ["task", "CPU %", "wake/s"], tasks(taskCosts(lastRust, rust), 14)));
    const processRows = own
      .slice(0, 10)
      .map((c) => [escape(c.name), num(c.cpuPercent, 2), num(c.wakeupsPerSecond, 0), num(c.memoryMb ?? 0)]);
    parts.push(table("Processes", ["process", "CPU %", "wake/s", "memory MB"], processRows));
    const rustCommands = new Map(rates(lastRust.commands, rust.commands, seconds).map((r) => [r.name, r]));
    const names = new Set([...rustCommands.keys(), ...invokesByCommand.keys()]);
    const rows = [...names]
      .filter((n) => n !== "holmlet_meter")
      .map((n) => ({ n, page: invokesByCommand.get(n), rust: rustCommands.get(n) }))
      .sort((a, b) => (b.page?.perSecond ?? b.rust?.perSecond ?? 0) - (a.page?.perSecond ?? a.rust?.perSecond ?? 0))
      .slice(0, 16)
      .map(({ n, page, rust: r }) => [
        `${tag(commandFeature(n, modules))}${escape(n)}`,
        num(page?.perSecond ?? r?.perSecond ?? 0),
        page ? num(page.meanMs, 2) : "",
        r ? num(r.meanMs, 3) : "",
      ]);
    parts.push(table("Commands", ["command", "calls/s", "round trip ms", "Rust ms"], rows));
  } else if (!rust) {
    parts.push(`<div style="opacity:.7">Rust: not available (the page runs outside the app).</div>`);
  }
  parts.push(table("Events received", ["window · event", "/s", "handler ms/s"], pageRows.events.slice(0, 16)));
  parts.push(table("Long frames and their scripts", ["window · source", "ms/s"], pageRows.scripts.slice(0, 12)));
  parts.push(table("Frames while animating", ["window", "frames", "p50 ms", "p95 ms", "> 20 ms"], pageRows.frames));
  parts.push(table("Store writes", ["window · store", "/s"], pageRows.stores.slice(0, 16)));
  if (rust) lastRust = rust;

  const content = box.querySelector<HTMLDivElement>("[data-meter-content]");
  if (content) content.innerHTML = parts.join("") || `<div style="opacity:.7">Measuring…</div>`;
}

function show(open: boolean) {
  if (open && !box) {
    box = document.createElement("div");
    Object.assign(box.style, {
      position: "fixed",
      right: "8px",
      bottom: "8px",
      width: "500px",
      maxHeight: "calc(100vh - 16px)",
      overflow: "auto",
      zIndex: "2147483647",
      background: "rgba(14, 16, 20, 0.95)",
      color: "#e8e8e8",
      font: "11px/1.35 ui-monospace, Consolas, monospace",
      padding: "8px 10px",
      borderRadius: "8px",
      boxShadow: "0 6px 24px rgba(0,0,0,.4)",
    });
    box.innerHTML = `<div style="display:flex;justify-content:space-between;font-weight:700">Holmlet meter <span style="opacity:.6;font-weight:400">every second · Ctrl+Shift+M</span></div><div data-meter-content><div style="opacity:.7">Measuring…</div></div>`;
    document.body.append(box);
    timer = setInterval(() => void refresh(), EVERY_MS);
    void refresh();
  } else if (!open && box) {
    clearInterval(timer);
    box.remove();
    box = null;
    lastRust = null;
    lastPages.clear();
  }
  try {
    sessionStorage.setItem(OPEN_KEY, open ? "1" : "");
  } catch {
    // No storage: the panel starts closed next time.
  }
}

addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.shiftKey && !e.altKey && e.code === "KeyM") {
    e.preventDefault();
    show(!box);
  }
});
(window as unknown as { __holmletMeterPanel?: (open: boolean) => void }).__holmletMeterPanel = show;
if (sessionStorage.getItem(OPEN_KEY)) show(true);
