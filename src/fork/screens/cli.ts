// The command line companion's requests that the interface answers: the profiles, applying one, and a change on a screen, which goes
// the way a change made by hand goes (the group, the permissions, the confirmations). Rust answers list, get, capabilities, up and
// down itself. The work is passed in, so the answers are tested without the app.

import type { CliRequest, ScreenError, Setting } from "./types.ts";

export interface CliWork {
  profiles(): { id: string; name: string }[];
  /** Applies a profile; its results by screen and setting. */
  apply(id: string): Promise<{ screen: string; setting: string; value: number; error: ScreenError | null }[] | null>;
  /** A change made by hand on one screen; the level confirmed. Rejects with a ScreenError. */
  set(id: string, setting: Setting, value: number, confirm: boolean): Promise<number>;
}

export interface CliAnswer {
  request: number;
  result: unknown;
  error: string | null;
}

const SETTINGS: readonly string[] = ["brightness", "contrast", "volume", "color", "input", "power", "rotation"];

export async function answer(req: CliRequest, work: CliWork, toError: (e: unknown) => ScreenError): Promise<CliAnswer> {
  const done = (result: unknown): CliAnswer => ({ request: req.request, result, error: null });
  const fail = (error: string): CliAnswer => ({ request: req.request, result: null, error });
  try {
    switch (req.op) {
      case "profiles":
        return done(work.profiles());
      case "apply-profile": {
        if (!req.id) return fail("invalid");
        const results = await work.apply(req.id);
        if (!results?.length) return fail("invalid");
        const failed = results.filter((r) => r.error).length;
        // A partial result is an answer with its failures, which the companion reports apart from a refusal.
        return { request: req.request, result: { results, partial: failed > 0 && failed < results.length }, error: results.length && failed === results.length ? "failed" : null };
      }
      case "set": {
        if (!req.id || !req.setting || !SETTINGS.includes(req.setting) || typeof req.value !== "number" || !Number.isInteger(req.value)) return fail("invalid");
        if (req.value < 0 || req.value > 65535 || (["brightness", "contrast", "volume"].includes(req.setting) && req.value > 100)) return fail("invalid");
        const value = await work.set(req.id, req.setting as Setting, req.value, req.confirm === true);
        return done({ id: req.id, setting: req.setting, value });
      }
      default:
        return fail("unsupported");
    }
  } catch (e) {
    return fail(toError(e));
  }
}
