import { test } from "node:test";
import assert from "node:assert/strict";
import { profileOsd } from "./osd.ts";

const tr = (s: string, v?: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(v?.[k] ?? ""));

test("a profile is a success only when it wrote something and nothing failed", () => {
  assert.equal(profileOsd("Bureau", 0, 2, tr).tone, "normal");
  assert.equal(profileOsd("Bureau", 1, 2, tr).text, "Bureau · 1 von 2 fehlgeschlagen");
  assert.equal(profileOsd("Bureau", 2, 2, tr).text, "Bureau · nicht angewendet");
  // Every screen of the profile absent: nothing written, never shown as a success.
  const none = profileOsd("Bureau", 0, 0, tr);
  assert.deepEqual([none.text, none.tone], ["Bureau · nicht angewendet", "warning"]);
});
