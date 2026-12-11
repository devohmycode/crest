import { test } from "node:test";
import assert from "node:assert/strict";
import { BRAND, rebrand } from "./brand.ts";

test("the app's name replaces Crest as a word, in every script", () => {
  assert.equal(rebrand("Crest aus- und einblenden"), `${BRAND} aus- und einblenden`);
  assert.equal(rebrand("Crest-Taskleiste"), `${BRAND}-Taskleiste`);
  assert.equal(rebrand("Quit Crest."), `Quit ${BRAND}.`);
  assert.equal(rebrand("打开 Crest 设置"), `打开 ${BRAND} 设置`);
  assert.equal(rebrand("Crest's taskbar"), `${BRAND}'s taskbar`);
});

test("addresses, lower-case words and texts without the name stay as they are", () => {
  assert.equal(rebrand("Once a day to crestisland.app"), "Once a day to crestisland.app");
  assert.equal(rebrand("the crest style"), "the crest style");
  assert.equal(rebrand("Crestline"), "Crestline");
  assert.equal(rebrand("Übersicht"), "Übersicht");
});
