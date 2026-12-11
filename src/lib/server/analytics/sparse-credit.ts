/**
 * Scoring for a medication on an interval longer than a day, whose doses
 * belong to no particular civil day.
 *
 * Such a medication expects a FRACTION of a dose a day (a half for 48h, a
 * seventh for 168h). Scored day by day, that fraction was charged every day
 * and the whole dose credited on the one day it was taken, which was wrong
 * three ways: a perfectly taken 48h medication drew weeks of 86% and 100% in
 * turn (3 or 4 doses against 3.5 expected), the short last week of a weekly
 * one read 0%, and every day between doses drew 0% on the daily chart.
 *
 * So it is scored by PERIOD. The daily fractions accrue until they reach a
 * whole dose; the day they do closes a period that expects that many doses
 * (`expected` on that day, 0 on every other), and the doses taken anywhere in
 * the period are credited against it, capped at what it expected. A day or a
 * week then reads these pairs like any other medication's.
 *
 * A period boundary is where the series happens to start counting, not where
 * the patient's own rhythm falls, so a dose a day early or late lands in the
 * neighbouring period. A dose a period could not use therefore settles a
 * shortfall in the period before it, else the one after it, once. The cost is
 * stated: two doses close together hide one miss beside them.
 *
 * The trailing days that have not yet accrued a whole dose expect nothing,
 * so they are a gap, never 0%; their doses can still settle the period before.
 */
export type SparseDay = { expected: number; taken: number };
export type SparseDayCredit = { expected: number; credited: number };

/** Seven sevenths must close a week: float sums of 1/7 land just under 1. */
const EPSILON = 1e-9;

export function creditSparseDays(days: readonly SparseDay[]): SparseDayCredit[] {
  type Period = { closesOn: number | null; expected: number; taken: number };
  const periods: Period[] = [];
  let accrued = 0;
  let taken = 0;
  days.forEach((day, i) => {
    accrued += day.expected;
    taken += day.taken;
    const whole = Math.floor(accrued + EPSILON);
    if (whole >= 1) {
      periods.push({ closesOn: i, expected: whole, taken });
      accrued = Math.max(0, accrued - whole);
      taken = 0;
    }
  });
  periods.push({ closesOn: null, expected: 0, taken });

  const credited = periods.map((p) => Math.min(p.expected, p.taken));
  const spare = periods.map((p, i) => p.taken - credited[i]);
  periods.forEach((p, i) => {
    for (const neighbour of [i - 1, i + 1]) {
      if (neighbour < 0 || neighbour >= periods.length) continue;
      const use = Math.min(p.expected - credited[i], spare[neighbour]);
      if (use > 0) {
        credited[i] += use;
        spare[neighbour] -= use;
      }
    }
  });

  const out: SparseDayCredit[] = days.map(() => ({ expected: 0, credited: 0 }));
  periods.forEach((p, i) => {
    if (p.closesOn !== null) out[p.closesOn] = { expected: p.expected, credited: credited[i] };
  });
  return out;
}
