// What a bench result is judged against (scripts/bench/check.mjs): the budgets of scripts/bench/budgets.json, and the
// reference it must not fall behind. Plain code, tested without the app.

import { KEY_METRICS, type BenchResult } from "./metrics.ts";

export interface Budget {
  scenario: string;
  metric: string;
  max: number;
  why?: string;
}

export interface Budgets {
  /** How much worse than the reference a key metric may get, in percent. */
  tolerancePercent: number;
  /**
   * Differences smaller than these are noise whatever their percentage, by the end of the metric's name
   * ("frames.p95" covers "notch.frames.p95").
   */
  floors: Record<string, number>;
  budgets: Budget[];
}

export interface BudgetVerdict extends Budget {
  value: number | undefined;
  reference: number | undefined;
  /** Within the budget, or not measured in this result. */
  ok: boolean;
  /** Over the budget in the reference already: shown, not counted as a failure until the reference meets it. */
  known: boolean;
}

export interface Regression {
  scenario: string;
  metric: string;
  reference: number;
  value: number;
  percent: number;
}

export interface Judgement {
  budgets: BudgetVerdict[];
  /** Key metrics worse than the reference beyond the tolerance and the floor. */
  regressions: Regression[];
  /** Key metrics better than the reference beyond the tolerance and the floor. */
  improvements: Regression[];
  /** A regression, or a budget the reference met and this result does not. */
  failed: boolean;
}

/** The floor that applies to a metric: the longest suffix of its name that has one, else 0. */
export function floorOf(metric: string, floors: Record<string, number>): number {
  let best = "";
  for (const key of Object.keys(floors)) if (metric.endsWith(key) && key.length > best.length) best = key;
  return best ? floors[best] : 0;
}

/** Every key metric is one where more is worse: CPU, wake-ups, memory, time to ready, frame time. */
export function judge(result: BenchResult, reference: BenchResult, budgets: Budgets): Judgement {
  const value = (r: BenchResult, scenario: string, metric: string) => r.scenarios[scenario]?.median[metric];
  const verdicts = budgets.budgets.map((b) => {
    const v = value(result, b.scenario, b.metric);
    const ref = value(reference, b.scenario, b.metric);
    const ok = v === undefined || v <= b.max;
    return { ...b, value: v, reference: ref, ok, known: !ok && ref !== undefined && ref > b.max };
  });
  const regressions: Regression[] = [];
  const improvements: Regression[] = [];
  for (const [scenario, keys] of Object.entries(KEY_METRICS)) {
    for (const metric of keys) {
      const v = value(result, scenario, metric);
      const ref = value(reference, scenario, metric);
      if (v === undefined || ref === undefined) continue;
      const change = v - ref;
      if (Math.abs(change) <= floorOf(metric, budgets.floors)) continue;
      const percent = ref === 0 ? 100 : (change / Math.abs(ref)) * 100;
      if (Math.abs(percent) <= budgets.tolerancePercent) continue;
      const row = { scenario, metric, reference: ref, value: v, percent: Math.round(percent * 10) / 10 };
      (change > 0 ? regressions : improvements).push(row);
    }
  }
  return { budgets: verdicts, regressions, improvements, failed: regressions.length > 0 || verdicts.some((b) => !b.ok && !b.known) };
}
