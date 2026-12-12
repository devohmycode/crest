// The pages' micro-benchmarks (npm run bench:micro, with the Rust ones of src-tauri/benches/hot.rs): the closed notch's row
// planned, as on each change of what it shows; the bar's search over apps and tools, as on each key typed; the lyrics parsed,
// as for each song found. Inputs are made here in the shapes the app hands these modules.

import { Bench } from "tinybench";
import { planRow, type RowItem } from "../../notch/row/layout.ts";
import { appHits, toolHits } from "../../features/taskbar/search/catalog.ts";
import type { LauncherApp } from "../../features/launcher/apps.ts";
import { parseLrc, withExtra } from "../../features/now-playing/lrc.ts";

/** One benchmark's timing, in nanoseconds per call. */
export interface MicroResult {
  name: string;
  meanNs: number;
  medianNs: number;
  p99Ns: number;
  /** Relative margin of error of the mean, in percent. */
  rme: number;
  samples: number;
}

/** A closed notch's row with most parts on: fixed parts, the title, the rings carousel. */
export function rowItems(): RowItem[] {
  const fixed = (id: string, width: number): RowItem => ({ id, kind: "fixed", width });
  return [
    fixed("cover", 24),
    fixed("equalizer", 26),
    { id: "title", kind: "title", text: 240 },
    fixed("clock", 44),
    fixed("weather", 52),
    fixed("timer", 48),
    fixed("downloads", 30),
    fixed("battery", 34),
    fixed("eyes", 40),
    { id: "rings", kind: "carousel", items: [28, 28, 28, 28, 28], gap: 6 },
  ];
}

/** `count` Start menu apps with names made of common words. */
export function apps(count = 300): LauncherApp[] {
  const first = ["Visual", "Microsoft", "Adobe", "Google", "Windows", "Steam", "Epic", "Notepad", "Paint", "Power", "Sound", "Photo"];
  const second = ["Studio", "Code", "Editor", "Player", "Manager", "Toolkit", "Browser", "Viewer", "Center", "Shell", "Recorder", "Helper"];
  return Array.from({ length: count }, (_, i) => {
    const name = `${first[i % first.length]} ${second[Math.floor(i / first.length) % second.length]} ${Math.floor(i / 144) || ""}`.trim();
    return { id: `shell:AppsFolder\\${name}`, name, source: "start" as const };
  });
}

/** A song of `lines` enhanced LRC lines (a stamp before each word), with its translation as LRC. */
export function song(lines = 60): { lrc: string; translation: string } {
  const stamp = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${(s % 60).toFixed(2).padStart(5, "0")}`;
  const words = ["Like ", "sinking ", "into ", "the ", "night ", "sky"];
  const lrc = Array.from({ length: lines }, (_, i) => {
    const at = 1 + i * 4;
    return `[${stamp(at)}]${words.map((w, k) => `<${stamp(at + k * 0.6)}>${w}`).join("")}<${stamp(at + 3.6)}>`;
  });
  const translation = Array.from({ length: lines }, (_, i) => `[${stamp(1 + i * 4)}]Line ${i} translated`);
  return { lrc: ["[ar:Artist]", "[ti:Song]", ...lrc].join("\n"), translation: translation.join("\n") };
}

/** Runs every page benchmark for about `time` ms each and returns their timings. */
export async function runPageBench(time = 500): Promise<MicroResult[]> {
  const bench = new Bench({ time });
  const items = rowItems();
  bench.add("row/plan, roomy", () => planRow(items, 900, 1));
  bench.add("row/plan, tight", () => planRow(items, 300, 1.5));
  const list = apps(300);
  const tr = (key: string) => key;
  bench.add("search/apps, 300 apps", () => appHits(list, "vis st", () => false, tr));
  const tools = ["overview", "media", "timer", "todos", "notes", "clipboard", "weather", "calendar", "github", "terminal"].map((id) => ({ id, label: id }));
  const names = { tr, others: (key: string) => [key] };
  bench.add("search/tools, 10 tools", () => toolHits("cal", tools, names));
  const { lrc, translation } = song(60);
  bench.add("lyrics/parse lrc, 60 lines", () => parseLrc(lrc));
  bench.add("lyrics/with translation, 60 lines", () => withExtra(parseLrc(lrc), translation, "translation"));
  await bench.run();
  return bench.tasks.map((task) => {
    const result = task.result;
    if (result.state !== "completed") throw new Error(`${task.name}: ${result.state}`);
    const ns = (ms: number) => Math.round(ms * 1e6 * 10) / 10;
    return {
      name: task.name,
      meanNs: ns(result.latency.mean),
      medianNs: ns(result.latency.p50),
      p99Ns: ns(result.latency.p99),
      rme: Math.round(result.latency.rme * 100) / 100,
      samples: result.latency.samplesCount,
    };
  });
}
