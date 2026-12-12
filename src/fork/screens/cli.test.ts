import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, type CliWork } from "./cli.ts";
import { screenError } from "./types.ts";

const work = (over: Partial<CliWork> = {}): CliWork => ({
  profiles: () => [{ id: "p1", name: "Bureau" }],
  apply: async (id) => (id === "p1" ? [{ screen: "a", setting: "brightness", value: 65, error: null }, { screen: "b", setting: "brightness", value: 45, error: "timeout" }] : null),
  set: async (_id, _s, value) => value,
  ...over,
});

test("a script lists the profiles and applies one; a partial result is not a refusal", async () => {
  assert.deepEqual(await answer({ request: 1, op: "profiles" }, work(), screenError), { request: 1, result: [{ id: "p1", name: "Bureau" }], error: null });
  const r = await answer({ request: 2, op: "apply-profile", id: "p1" }, work(), screenError);
  assert.equal(r.error, null);
  assert.equal((r.result as { partial: boolean }).partial, true);
  assert.equal((await answer({ request: 3, op: "apply-profile", id: "nope" }, work(), screenError)).error, "invalid");
});

test("a change on a screen goes through the same work as one by hand, and its refusal comes back as such", async () => {
  assert.deepEqual(await answer({ request: 4, op: "set", id: "b", setting: "brightness", value: 55 }, work(), screenError), { request: 4, result: { id: "b", setting: "brightness", value: 55 }, error: null });
  const denied = await answer({ request: 5, op: "set", id: "b", setting: "input", value: 17 }, work({ set: () => Promise.reject("denied") }), screenError);
  assert.equal(denied.error, "denied");
  assert.equal((await answer({ request: 6, op: "set", id: "b", setting: "gamma", value: 1 }, work(), screenError)).error, "invalid");
  assert.equal((await answer({ request: 7, op: "dance" }, work(), screenError)).error, "unsupported");
});

test("an invalid level never reaches the linked group, and an empty profile cannot signal success", async () => {
  let writes = 0;
  const handlers = work({ apply: async () => [], set: async () => ++writes });
  for (const value of [-1, 101, 2.5, Infinity]) {
    assert.equal((await answer({ request: 8, op: "set", id: "a", setting: "brightness", value }, handlers, screenError)).error, "invalid");
  }
  assert.equal(writes, 0);
  assert.equal((await answer({ request: 9, op: "apply-profile", id: "p1" }, handlers, screenError)).error, "invalid");
});
