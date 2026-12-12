// The measuring build's hook, in its notch window only (boot.ts loads it when Vite builds in "bench" mode): the bench
// (scripts/bench/run.mjs) changes settings through the app's own store, as a click in the settings would, and reads which
// tools the notch shows. A release build has none of it.

import { settings } from "../../settings/store.ts";
import { getPath, setPath } from "./config.ts";

const bench = {
  get: (path: string): unknown => getPath(settings.get(), path),
  set: (path: string, value: unknown): void => settings.set((s) => setPath(s, path, value)),
  /** The tools the notch shows, in their order. */
  tools: (): string[] => settings.get().tools.filter((t) => t.enabled).map((t) => t.id),
};

(window as unknown as { __holmletBench?: typeof bench }).__holmletBench = bench;
