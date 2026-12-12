import { test } from "node:test";
import assert from "node:assert/strict";
import { writer } from "./queue.ts";

test("a burst of 50 levels ends on the last one, and only two writes go out", async () => {
  const sent: number[] = [];
  let level = 0;
  const w = writer(async (_k, v) => {
    sent.push(v);
    await new Promise((r) => setTimeout(r, 5));
    level = v;
    return v;
  });
  const all = Array.from({ length: 50 }, (_, i) => w.write("a/brightness", i + 1));
  const outcomes = await Promise.all(all);
  assert.equal(level, 50);
  assert.deepEqual(sent, [1, 50]);
  assert.equal(outcomes.filter((o) => "skipped" in o).length, 48);
  assert.equal(outcomes[0].stale, true);
  assert.deepEqual(outcomes[49], { value: 50, error: null, stale: false });
});

test("a slow screen does not hold the other one", async () => {
  const order: string[] = [];
  const w = writer(async (k, v) => {
    await new Promise((r) => setTimeout(r, k.startsWith("slow") ? 40 : 1));
    order.push(k);
    return v;
  });
  await Promise.all([w.write("slow/brightness", 10), w.write("fast/brightness", 20)]);
  assert.deepEqual(order, ["fast/brightness", "slow/brightness"]);
});

test("an error comes back as one, never as the level asked", async () => {
  const w = writer(() => Promise.reject("timeout"));
  assert.deepEqual(await w.write("a/brightness", 30), { value: null, error: "timeout", stale: false });
});
