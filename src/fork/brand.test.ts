import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { BRAND, NOTIFY, rebrand } from "./brand.ts";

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
