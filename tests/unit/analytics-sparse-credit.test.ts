import { describe, it, expect } from "vitest";
import { creditSparseDays } from "$lib/server/analytics/sparse-credit";

const days = (expected: number, taken: number[]) => taken.map((t) => ({ expected, taken: t }));
const pairs = (out: { expected: number; credited: number }[]) =>
  out.map((d) => `${d.credited}/${d.expected}`);

/** Doses taken exactly every `hours`, the first at `firstHour` of day one. */
function onTime(hours: number, firstHour: number, length: number) {
  const taken = Array<number>(length).fill(0);
  for (let at = firstHour; at < length * 24; at += hours) taken[Math.floor(at / 24)] += 1;
  return days(24 / hours, taken);
}

describe("creditSparseDays", () => {
  it("expects a weekly dose on the day seven sevenths add up, and on no other", () => {
    // Float sums of 1/7 land just under 1: without the tolerance the week
    // would fall due a day late, or never.
    const out = creditSparseDays(days(1 / 7, [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]));
    expect(pairs(out)).toEqual([...Array(6).fill("0/0"), "1/1", ...Array(6).fill("0/0"), "1/1"]);
  });

  it("credits a 48h medication whichever of its two days the dose falls on", () => {
    expect(pairs(creditSparseDays(days(0.5, [1, 0, 0, 1, 1, 0])))).toEqual([
      "0/0",
      "1/1",
      "0/0",
      "1/1",
      "0/0",
      "1/1",
    ]);
  });

  it("meets every due day of a medication taken on time, at any interval and start", () => {
    // Confined to the stretch between two due days, a 30h medication's doses
    // fall two to a stretch and then none: it read 75% with nothing missed.
    for (let hours = 25; hours <= 200; hours++) {
      for (let firstHour = 0; firstHour < hours; firstHour += 5) {
        const out = creditSparseDays(onTime(hours, firstHour, 120));
        const short = out.filter((d) => d.credited < d.expected).length;
        expect(short, `${hours}h from hour ${firstHour}`).toBe(0);
        expect(out.reduce((sum, d) => sum + d.expected, 0)).toBe(Math.floor((120 * 24) / hours));
      }
    }
  });

  it("shows a missed dose once, on the next due day, and nothing after it", () => {
    // Every 36 hours from 08:00, the third dose missed. Settling a due day
    // from doses taken after it moved this miss to the last day of the chart.
    const input = onTime(36, 8, 60);
    const doseDays = input.flatMap((d, i) => (d.taken > 0 ? [i] : []));
    const missedOn = doseDays[2];
    input[missedOn] = { ...input[missedOn], taken: input[missedOn].taken - 1 };

    const out = creditSparseDays(input);
    const short = out.flatMap((d, i) => (d.credited < d.expected ? [i] : []));

    expect(short).toHaveLength(1);
    expect(short[0]).toBeGreaterThanOrEqual(missedOn);
    expect(short[0] - missedOn).toBeLessThanOrEqual(2);
  });

  it("shows a miss where it happens for a medication with a daily dose as well", () => {
    // One and a half doses a day (a daily tablet and a 48h one), day five's
    // tablet missed: short there or the day after, not at the end.
    const input = days(1.5, Array(30).fill(0)).map((d, i) => ({
      ...d,
      taken: i % 2 === 0 ? 2 : 1,
    }));
    input[4] = { ...input[4], taken: 1 };

    const short = creditSparseDays(input).flatMap((d, i) => (d.credited < d.expected ? [i] : []));

    expect(short).toHaveLength(1);
    expect(short[0]).toBeLessThanOrEqual(5);
  });

  it("does not let a dose taken after a due day settle it", () => {
    // Due on days 2, 4, 6; the second dose is taken on day 5, a day late.
    expect(pairs(creditSparseDays(days(0.5, [1, 0, 0, 0, 1, 1])))).toEqual([
      "0/0",
      "1/1",
      "0/0",
      "0/1",
      "0/0",
      "1/1",
    ]);
  });

  it("carries a dose taken early to the due day it was for", () => {
    expect(pairs(creditSparseDays(days(0.5, [1, 1, 0, 0, 1, 0])))).toEqual([
      "0/0",
      "1/1",
      "0/0",
      "1/1",
      "0/0",
      "1/1",
    ]);
  });

  it("carries at most one dose, so a stockpile cannot pay for misses for ever", () => {
    // Four doses on day one, none after: one is held for the first due day
    // and the rest are not banked against the misses that follow.
    expect(pairs(creditSparseDays(days(0.5, [4, 0, 0, 0, 0, 0])))).toEqual([
      "0/0",
      "1/1",
      "0/0",
      "0/1",
      "0/0",
      "0/1",
    ]);
    // Two a day at most for a medication expecting one and a half.
    const fast = creditSparseDays(days(1.5, [9, 0, 0, 0]));
    expect(pairs(fast)).toEqual(["1/1", "2/2", "0/1", "0/2"]);
  });

  it("never credits a day beyond what it expected", () => {
    const out = creditSparseDays(days(0.5, [2, 2, 2, 2]));
    expect(pairs(out)).toEqual(["0/0", "1/1", "0/0", "1/1"]);
  });

  it("expects nothing of the days that have not accrued a whole dose", () => {
    // Nine days of a weekly medication: one due day, then two days that are
    // a gap, never 0%, whatever is taken on them.
    const out = creditSparseDays(days(1 / 7, [0, 0, 0, 1, 0, 0, 0, 1, 0]));
    expect(pairs(out).slice(7)).toEqual(["0/0", "0/0"]);
  });

  it("holds what has accrued across days that expect nothing", () => {
    // Not yet started, or paused, for two days: the dose falls due later.
    const out = creditSparseDays([
      { expected: 0.5, taken: 1 },
      { expected: 0, taken: 0 },
      { expected: 0, taken: 0 },
      { expected: 0.5, taken: 0 },
    ]);
    expect(pairs(out)).toEqual(["0/0", "0/0", "0/0", "1/1"]);
  });

  it("returns a day for every day, all empty when nothing is expected", () => {
    expect(pairs(creditSparseDays(days(0, [1, 0, 2])))).toEqual(["0/0", "0/0", "0/0"]);
    expect(creditSparseDays([])).toEqual([]);
  });
});
