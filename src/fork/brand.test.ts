import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFileSync } from "node:fs";
import { BRAND, MARK, NOTIFY, rebrand } from "./brand.ts";

test("the mark is the logo's H, symmetric, within the square crest's views crop", () => {
  for (const [x, y, w, h] of MARK) {
    assert.ok(x >= 160 && y >= 160 && x + w <= 864 && y + h <= 864, `${x},${y}`);
    assert.ok(MARK.some(([x2, y2, w2, h2]) => x2 === 1024 - x - w && y2 === y && w2 === w && h2 === h), `${x},${y} mirrored`);
  }
  const logo = readFileSync(new URL("../../assets/logo/holmlet-mark-mono.svg", import.meta.url), "utf8");
  const rects = [...logo.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"(?: rx="(\d+)")?/g)].map((m) => [+m[1], +m[2], +m[3], +m[4], +(m[5] ?? 0)]);
  assert.deepEqual(rects, MARK.map((r) => [...r]));
});

test("the app's name replaces Crest as a word, in every script", () => {
  assert.equal(rebrand("Crest aus- und einblenden"), `${BRAND} aus- und einblenden`);
  assert.equal(rebrand("Crest-Taskleiste"), `${BRAND}-Taskleiste`);
  assert.equal(rebrand("Quit Crest."), `Quit ${BRAND}.`);
  assert.equal(rebrand("打开 Crest 设置"), `打开 ${BRAND} 设置`);
  assert.equal(rebrand("Crest's taskbar"), `${BRAND}'s taskbar`);
});

test("the command line tool's name follows the app's", () => {
  assert.ok(existsSync(new URL(`../../src-tauri/src/bin/${NOTIFY}.rs`, import.meta.url)));
  assert.equal(rebrand("Skript-Anzeigen (crest-notify)"), `Skript-Anzeigen (${NOTIFY})`);
  assert.equal(rebrand("Nécessite les notifications en direct et crest-notify"), `Nécessite les notifications en direct et ${NOTIFY}`);
  assert.equal(rebrand("crest-notify.exe beside Crest"), `${NOTIFY}.exe beside ${BRAND}`);
});

test("addresses, lower-case words and texts without the name stay as they are", () => {
  assert.equal(rebrand("Once a day to crestisland.app"), "Once a day to crestisland.app");
  assert.equal(rebrand("Keine crest-plugin.json gefunden"), "Keine crest-plugin.json gefunden");
  assert.equal(rebrand("the crest style"), "the crest style");
  assert.equal(rebrand("Crestline"), "Crestline");
  assert.equal(rebrand("Übersicht"), "Übersicht");
});
