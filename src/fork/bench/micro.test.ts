import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { apps, rowItems, song } from "./micro.ts";
import { planRow } from "../../notch/row/layout.ts";
import { appHits } from "../../features/taskbar/search/catalog.ts";
import { parseLrc, withExtra } from "../../features/now-playing/lrc.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the micro-benchmarks' inputs do what the app's do: a row that fits or drops parts, apps found, a song parsed", () => {
  assert.deepEqual(planRow(rowItems(), 900, 1).dropped, []);
  assert.ok(planRow(rowItems(), 300, 1.5).dropped.length > 0);
  const list = apps(300);
  assert.equal(list.length, 300);
  assert.equal(new Set(list.map((a) => a.id)).size, 300);
  assert.ok(appHits(list, "vis st", () => false, (k) => k).length > 0);
  const { lrc, translation } = song(60);
  const lines = withExtra(parseLrc(lrc), translation, "translation");
  assert.equal(lines.length, 60);
  assert.equal(lines[0].words?.length, 6);
  assert.equal(lines[59].translation, "Line 59 translated");
});

test("both micro-benchmarks are plugged in: npm, the bench target, and one line in each module measured", () => {
  const scripts = (JSON.parse(read("../../../package.json")) as { scripts: Record<string, string> }).scripts;
  assert.equal(scripts["bench:micro"], "node scripts/bench/micro.mjs");
  const cargo = read("../../../src-tauri/Cargo.toml");
  assert.match(cargo, /\[\[bench\]\]\r?\nname = "hot"\r?\nharness = false/);
  assert.match(read("../../../src-tauri/src/audio.rs"), /#\[path = "fork\/bench_audio\.rs"\]\r?\npub mod bench;/);
  assert.match(read("../../../src-tauri/src/lyrics.rs"), /#\[path = "fork\/bench_lyrics\.rs"\]\r?\npub mod bench;/);
});
