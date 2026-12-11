import { describe, it, expect } from "vitest";
import { creditSparseDays } from "$lib/server/analytics/sparse-credit";

const days = (expected: number, taken: number[]) => taken.map((t) => ({ expected, taken: t }));
const pairs = (out: { expected: number; credited: number }[]) =>
  out.map((d) => `${d.credited}/${d.expected}`);

describe("creditSparseDays", () => {
  it("expects a weekly dose on the day seven sevenths add up, and on no other", () => {
    // Float sums of 1/7 land just under 1: without the tolerance the week
    // would close a day late, or never.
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

  it("shows a missed dose as a miss", () => {
    expect(pairs(creditSparseDays(days(0.5, [1, 0, 0, 0, 1, 0])))).toEqual([
      "0/0",
      "1/1",
      "0/0",
      "0/1",
      "0/0",
      "1/1",
    ]);
  });

  it("lets a dose a day late settle the period it missed", () => {
    // Periods close on days 2, 4, 6. The second dose is taken on day 5, a
    // day after its period closed: the third period holds two.
    expect(pairs(creditSparseDays(days(0.5, [1, 0, 0, 0, 1, 1])))).toEqual([
      "0/0",
      "1/1",
      "0/0",
      "1/1",
      "0/0",
      "1/1",
    ]);
  });

  it("lets a dose a day early settle the period after it", () => {
    expect(pairs(creditSparseDays(days(0.5, [1, 1, 0, 0, 1, 0])))).toEqual([
      "0/0",
      "1/1",
      "0/0",
      "1/1",
      "0/0",
      "1/1",
    ]);
  });

  it("spends a spare dose once, and only on a neighbouring period", () => {
    // Three doses in the first period, none after: one covers its own
    // period, one the next, and the third reaches no further.
    expect(pairs(creditSparseDays(days(0.5, [3, 0, 0, 0, 0, 0])))).toEqual([
      "0/0",
      "1/1",
      "0/0",
      "1/1",
      "0/0",
      "0/1",
    ]);
  });

  it("never credits a period beyond what it expected", () => {
    const out = creditSparseDays(days(0.5, [2, 2, 2, 2]));
    expect(out.every((d) => d.credited <= d.expected)).toBe(true);
    expect(pairs(out)).toEqual(["0/0", "1/1", "0/0", "1/1"]);
  });

  it("expects nothing of the days that have not accrued a whole dose", () => {
    // Nine days of a weekly medication: one period, then two days that are a
    // gap, never 0%.
    const out = creditSparseDays(days(1 / 7, [0, 0, 0, 1, 0, 0, 0, 0, 0]));
    expect(pairs(out).slice(7)).toEqual(["0/0", "0/0"]);
  });

  it("lets a dose in those trailing days settle the period before them", () => {
    const out = creditSparseDays(days(1 / 7, [0, 0, 0, 0, 0, 0, 0, 1, 0]));
    expect(pairs(out)[6]).toBe("1/1");
  });

  it("follows a rate that is not a whole number of days", () => {
    // Every 36 hours: doses at 0h, 36h, 72h, 108h fall on days 1, 2, 4, 5,
    // while two thirds a day closes periods on days 2, 3, 5, 6.
    const out = creditSparseDays(days(2 / 3, [1, 1, 0, 1, 1, 0]));
    expect(pairs(out)).toEqual(["0/0", "1/1", "1/1", "0/0", "1/1", "1/1"]);
  });

  it("holds what has accrued across days that expect nothing", () => {
    // Paused for two days mid-period (expected 0): the period closes later.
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
