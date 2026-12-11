// What the page side of the meter counts with, and how it names what it counts: plain code, tested without a page.

/** How many times something ran since the page loaded, and how long it took in all and at most. */
export interface TallyRow {
  name: string;
  count: number;
  totalMs: number;
  maxMs: number;
}

/** Counts and times by name. Only the counts move: the panel turns two readings into rates. */
export class Tally {
  private rows = new Map<string, TallyRow>();

  add(name: string, ms = 0): void {
    const row = this.rows.get(name);
    if (row) {
      row.count++;
      row.totalMs += ms;
      if (ms > row.maxMs) row.maxMs = ms;
    } else {
      this.rows.set(name, { name, count: 1, totalMs: ms, maxMs: ms });
    }
  }

  read(): TallyRow[] {
    return [...this.rows.values()].map((row) => ({ ...row }));
  }
}

/** Frame durations in whole milliseconds, the last bucket for 100 ms and more. */
export const FRAME_BUCKETS = 101;

/** Frame durations, kept as a histogram: two readings' difference gives the frames of the time between them. */
export class Frames {
  private buckets: number[] = new Array<number>(FRAME_BUCKETS).fill(0);

  add(ms: number): void {
    const i = Math.min(FRAME_BUCKETS - 1, Math.max(0, Math.floor(ms)));
    this.buckets[i]++;
  }

  read(): number[] {
    return [...this.buckets];
  }
}

/** The frames between two readings: how many, their 50th and 95th percentiles, and how many took over 20 ms. */
export function frameStats(before: readonly number[] | undefined, after: readonly number[]) {
  const span = after.map((n, i) => n - (before?.[i] ?? 0));
  const count = span.reduce((a, b) => a + b, 0);
  const at = (p: number) => {
    if (!count) return 0;
    let seen = 0;
    for (let i = 0; i < span.length; i++) {
      seen += span[i];
      if (seen >= p * count) return i;
    }
    return span.length - 1;
  };
  const over20 = span.slice(21).reduce((a, b) => a + b, 0);
  return { count, p50: at(0.5), p95: at(0.95), over20 };
}

/**
 * The command of an IPC request, from the address Tauri posts it to (http://ipc.localhost/<command> on Windows,
 * ipc://localhost/<command> elsewhere), or null for any other request.
 */
export function ipcCommand(input: unknown): string | null {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : null;
  if (!url) return null;
  for (const prefix of ["http://ipc.localhost/", "ipc://localhost/"]) {
    if (url.startsWith(prefix)) {
      try {
        return decodeURIComponent(url.slice(prefix.length));
      } catch {
        return url.slice(prefix.length);
      }
    }
  }
  return null;
}

/** The event name when a callback is an event's delivery ({event, payload, id}), else null. */
export function eventName(data: unknown): string | null {
  if (data === null || typeof data !== "object") return null;
  const { event, id } = data as { event?: unknown; id?: unknown };
  return typeof event === "string" && typeof id === "number" ? event : null;
}

/**
 * The source file a script address or a stack line points to, as a path under src/ ("features/media/store.ts"), or the file's
 * name for a bundled build ("index-3f2a.js"), or null.
 */
export function sourceOf(text: string | undefined | null): string | null {
  if (!text) return null;
  const own = /\/src\/([^?:#\s)]+\.(?:tsx?|jsx?))/.exec(text);
  if (own) return own[1];
  const file = /\/([^/?:#\s)]+\.(?:m?js|tsx?))(?:[?:#)\s]|$)/.exec(text);
  return file ? file[1] : null;
}

/** The feature a source file belongs to: its folder under features/, else its first folder ("notch", "lib"), else the file. */
export function featureOf(source: string): string {
  const parts = source.split("/");
  if (parts[0] === "features" && parts.length > 2) return parts[1];
  return parts.length > 1 ? parts[0] : source;
}

/** Where a store was made, from the stack taken as it was made: the first frame outside the store code and the meter. */
export function storeSite(stack: string | undefined): string | null {
  for (const line of (stack ?? "").split("\n").slice(1)) {
    const source = sourceOf(line);
    if (source && !/(?:^|\/)(?:lib\/store(?:Core)?\.ts|fork\/meter\/)/.test(source)) return source;
  }
  return null;
}
