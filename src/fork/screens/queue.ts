// Writes to one screen's setting, one at a time: while one is out, a newer level replaces the one waiting, so a drag or a burst of
// wheel notches ends on the last level asked for, and an older answer is flagged stale rather than shown over a newer one. Pure.

export type Outcome = { value: number; error: null; stale: boolean } | { value: null; error: unknown; stale: boolean } | { value: null; error: null; stale: true; skipped: true };

export function writer(send: (key: string, value: number) => Promise<number>) {
  const lanes = new Map<string, { busy: boolean; waiting: { value: number; done: (o: Outcome) => void } | null; seq: number }>();

  const run = (key: string, value: number, seq: number, done: (o: Outcome) => void) => {
    const lane = lanes.get(key)!;
    lane.busy = true;
    send(key, value).then(
      (v) => finish(key, { value: v, error: null, stale: lanes.get(key)!.seq !== seq }, done),
      (e) => finish(key, { value: null, error: e, stale: lanes.get(key)!.seq !== seq }, done),
    );
  };

  const finish = (key: string, outcome: Outcome, done: (o: Outcome) => void) => {
    const lane = lanes.get(key)!;
    lane.busy = false;
    done(outcome);
    const next = lane.waiting;
    lane.waiting = null;
    if (next) run(key, next.value, lane.seq, next.done);
  };

  return {
    /** Asks for `value`; resolves with the confirmed level, the error, or `skipped` when a newer level took its place first. */
    write(key: string, value: number): Promise<Outcome> {
      const lane = lanes.get(key) ?? { busy: false, waiting: null, seq: 0 };
      lanes.set(key, lane);
      const seq = ++lane.seq;
      return new Promise((done) => {
        if (!lane.busy) return run(key, value, seq, done);
        lane.waiting?.done({ value: null, error: null, stale: true, skipped: true });
        lane.waiting = { value, done };
      });
    },
    /** Whether a write to `key` is out or waiting. */
    busy: (key: string) => !!lanes.get(key)?.busy,
  };
}
