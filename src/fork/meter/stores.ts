// Counts the writes to every store, for the meter (page.ts reads them). storeCore.ts hands each store here as it makes it.

import type { Store } from "../../lib/storeCore.ts";
import { storeSite } from "./tally.ts";

interface Counted {
  key: string | undefined;
  /** Taken as the store was made: its stack says which module made it. Read only when the meter is read. */
  made: Error;
  sets: number;
}

const counted: Counted[] = [];

/** Wraps the store's `set` to count its calls. */
export function countSets<T>(store: Store<T>, key?: string): void {
  const entry: Counted = { key, made: new Error(), sets: 0 };
  counted.push(entry);
  const set = store.set;
  store.set = (next) => {
    entry.sets++;
    set(next);
  };
}

/** Writes per store since the page loaded, named after the module that made the store (and its saved key, if any). */
export function storeWrites(): { name: string; count: number }[] {
  const byName = new Map<string, number>();
  for (const { key, made, sets } of counted) {
    if (!sets) continue;
    const site = storeSite(made.stack) ?? "unknown";
    const name = key ? `${site} (${key})` : site;
    byName.set(name, (byName.get(name) ?? 0) + sets);
  }
  return [...byName].map(([name, count]) => ({ name, count }));
}
