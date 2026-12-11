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
 * So it is scored as a RUNNING BALANCE. The daily fractions accrue, and each
 * day they reach a whole dose that day falls due for it (`expected` on that
 * day, 0 on every other). Doses taken go into a balance as they are taken; a
 * due day is credited from the balance, capped at what it expected, and what
 * is left carries forward. A day or a week then reads these pairs like any
 * other medication's.
 *
 * Taken on time, at ANY interval and from any starting hour, every due day is
 * met: a stretch long enough to accrue `n` doses always holds at least `n` of
 * them. A missed dose leaves the next due day short and is seen there, within
 * one interval of when it happened, and nothing after it is disturbed.
 *
 * Two rules it does NOT have, each tried and wrong. A dose taken AFTER a due
 * day never settles it: read back, one real miss borrowed from the due day
 * after it, which borrowed from the next, and surfaced on the last day of the
 * chart. And the balance is not confined to a "period" between due days:
 * confined, a perfectly taken 30h medication read 75%, because its doses fall
 * two to a period and then none.
 *
 * The cost is stated. What carries forward is capped at one day's worth
 * (`carryLimit`), so a stockpile of extra doses cannot pay for misses for
 * ever, but ONE extra dose does hide one later miss: the count of doses taken
 * then equals the count expected, which is also what the headline reports. A
 * dose taken late is a miss on the day it fell due and a carried dose after.
 *
 * The trailing days that have not yet accrued a whole dose expect nothing, so
 * they are a gap, never 0%.
 */
export type SparseDay = { expected: number; taken: number };
export type SparseDayCredit = { expected: number; credited: number };

/** Seven sevenths must fall due on day seven: float sums of 1/7 land just under 1. */
const EPSILON = 1e-9;

export function creditSparseDays(days: readonly SparseDay[]): SparseDayCredit[] {
  // The most that may wait in the balance: the doses of one day at this
  // medication's fastest rate, and never less than one, which is the dose
  // already taken for the due day ahead.
  const carryLimit = Math.max(1, ...days.map((day) => Math.ceil(day.expected - EPSILON)));
  let accrued = 0;
  let balance = 0;
  return days.map((day) => {
    accrued += day.expected;
    balance += day.taken;
    const due = Math.floor(accrued + EPSILON);
    const credited = Math.min(due, balance);
    if (due >= 1) accrued = Math.max(0, accrued - due);
    balance = Math.min(balance - credited, carryLimit);
    return { expected: due, credited };
  });
}
