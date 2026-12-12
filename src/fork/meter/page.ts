// The page side of the meter, in every window boot.ts runs in: calls to Rust and their round trip, events and the time their
// handlers take, long frames and the scripts that made them long, frame times while something animates, writes to the stores.
// Rust counts its own side (src-tauri/src/fork/meter.rs).
//
// Nothing runs on its own: each counter is a few operations on the path it counts, and frames are counted only while something
// animates. A reading is taken when asked: `window.__holmletMeter.read()` in this window, or for every
// window through localStorage (`ASK`), which each window answers under `REPORT` + its name.

import { Frames, Tally, eventName, ipcCommand, sourceOf, type TallyRow } from "./tally.ts";
import { storeWrites } from "./stores.ts";

export const ASK = "holmlet-meter:ask";
export const REPORT = "holmlet-meter:report:";

export interface PageReading {
  /** The window's label (notch, settings, taskbar…). */
  window: string;
  /** Date.now() when read: readings of different windows share this clock. */
  sentAt: number;
  /** Requests to Rust by command, with their round trip. */
  invokes: TallyRow[];
  /** Events received by name, with the time their handlers took. */
  events: TallyRow[];
  /** Frames over 50 ms, and the scripts that ran in them by source file. */
  longFrames: TallyRow[];
  scripts: TallyRow[];
  /** Histogram of frame times while something animates (tally.ts `frameStats`). */
  frames: number[];
  stores: { name: string; count: number }[];
}

const invokes = new Tally();
const events = new Tally();
const longFrames = new Tally();
const scripts = new Tally();
const frames = new Frames();
let label = "";

interface TauriInternals {
  metadata?: { currentWindow?: { label?: string } };
  callbacks?: unknown;
}

export function readPage(): PageReading {
  return {
    window: label,
    sentAt: Date.now(),
    invokes: invokes.read(),
    events: events.read(),
    longFrames: longFrames.read(),
    scripts: scripts.read(),
    frames: frames.read(),
    stores: storeWrites(),
  };
}

/** Starts counting in this window. Does nothing outside a page (tests) or a second time. */
export function installMeter(): void {
  if (typeof window === "undefined" || label) return;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  label = internals?.metadata?.currentWindow?.label ?? `${location.pathname.replace(/^\/|\.html$/g, "") || "index"}`;
  countInvokes();
  countEvents(internals);
  watchLongFrames();
  sampleFrames();
  answerAsks();
  (window as unknown as { __holmletMeter?: { read: () => PageReading } }).__holmletMeter = { read: readPage };
}

// Tauri posts every command with fetch, looked up on the window at each call (its ipc-protocol.js): its round trip is timed here.
function countInvokes() {
  const real = window.fetch;
  window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
    const name = ipcCommand(input);
    if (!name) return real.call(window, input, init);
    const started = performance.now();
    const done = () => invokes.add(name, performance.now() - started);
    return real.call(window, input, init).then(
      (response) => {
        done();
        return response;
      },
      (error: unknown) => {
        done();
        throw error;
      },
    );
  } as typeof fetch;
}

// Tauri's invoke and callbacks cannot be replaced (defined read-only), but it keeps every callback in a Map it shows for
// debugging: each callback put in it is wrapped, and those that receive an event are counted and timed under its name.
function countEvents(internals: TauriInternals | undefined) {
  const callbacks = internals?.callbacks;
  if (!(callbacks instanceof Map)) return;
  const set = callbacks.set;
  callbacks.set = function (this: Map<unknown, unknown>, id: unknown, run: (data: unknown) => unknown) {
    return set.call(this, id, (data: unknown) => {
      const name = eventName(data);
      if (name === null) return run(data);
      const started = performance.now();
      try {
        return run(data);
      } finally {
        events.add(name, performance.now() - started);
      }
    });
  };
}

interface ScriptTiming {
  duration: number;
  sourceURL?: string;
  invoker?: string;
}

// Frames over 50 ms, with the scripts that ran in them (long-animation-frame), or long tasks where that is not supported.
function watchLongFrames() {
  const types = typeof PerformanceObserver === "undefined" ? [] : (PerformanceObserver.supportedEntryTypes ?? []);
  try {
    if (types.includes("long-animation-frame")) {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          longFrames.add("frame", entry.duration);
          for (const script of (entry as unknown as { scripts?: ScriptTiming[] }).scripts ?? []) {
            scripts.add(sourceOf(script.sourceURL) ?? script.invoker ?? "unknown", script.duration);
          }
        }
      }).observe({ type: "long-animation-frame", buffered: true });
    } else if (types.includes("longtask")) {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longFrames.add("task", entry.duration);
      }).observe({ type: "longtask", buffered: true });
    }
  } catch {
    // An observer the webview refuses: no long frames counted.
  }
}

// Frame times while something animates. A script animation (the notch's, by motion) asks for each next frame from the frame
// before: each such frame is counted, with the time since the one before. A CSS animation or transition runs without a
// script: while one runs, the meter asks for the frames itself. A single frame asked for once (a measure) is not counted.
// requestAnimationFrame is replaced before any other module reads it (boot.ts starts the meter first).
function sampleFrames() {
  const ask = window.requestAnimationFrame.bind(window);
  let last = 0;
  let continued = false;
  let inFrame = false;
  window.requestAnimationFrame = (callback: FrameRequestCallback) => {
    if (inFrame) continued = true;
    return ask((now) => {
      if (now !== last) {
        if (continued && last) frames.add(now - last);
        last = now;
        continued = false;
      }
      inFrame = true;
      try {
        callback(now);
      } finally {
        inFrame = false;
      }
    });
  };
  let sampling = false;
  const running = () => document.getAnimations().some((a) => a.playState === "running");
  const tick = () => {
    if (running()) window.requestAnimationFrame(tick);
    else sampling = false;
  };
  const start = () => {
    if (sampling) return;
    sampling = true;
    window.requestAnimationFrame(tick);
  };
  for (const type of ["animationstart", "transitionrun"]) document.addEventListener(type, start, { capture: true, passive: true });
}

// The panel, in another window, asks every window at once through localStorage; each one answers under its own key.
function answerAsks() {
  addEventListener("storage", (e) => {
    if (e.key !== ASK || !e.newValue) return;
    try {
      localStorage.setItem(REPORT + label, JSON.stringify(readPage()));
    } catch {
      // No storage: this window's counters are not shown elsewhere.
    }
  });
}
