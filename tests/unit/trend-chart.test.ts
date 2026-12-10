import { describe, it, expect } from "vitest";
import {
  bucketTrend,
  buildTrendChartShape,
  DAILY_TREND_LIMIT,
  dayScore,
  measuredTrendValues,
  trendIsDrawn,
  trendSpansYears,
} from "$lib/utils/trend-chart";

describe("buildTrendChartShape", () => {
  it("places values on a fixed 0-100 scale, not the range it is given", () => {
    // 100 and 50 on a 100-high box with no inset: top and the middle. A
    // min-max scale would put 50 on the baseline.
    const shape = buildTrendChartShape([100, 50], 200, 100, { inset: 0 });
    expect(shape.lines).toEqual(["M 0 0 L 200 50"]);
    expect(shape.areas).toEqual(["M 0 0 L 200 50 L 200 100 L 0 100 Z"]);
  });

  it("breaks the line at a null instead of dropping to zero", () => {
    const shape = buildTrendChartShape([100, 100, null, 0, 0], 400, 100, { inset: 0 });
    expect(shape.lines).toEqual(["M 0 0 L 100 0", "M 300 100 L 400 100"]);
    expect(shape.dots).toEqual([]);
  });

  it("draws a value with a gap on both sides as a dot", () => {
    const shape = buildTrendChartShape([null, 50, null], 200, 100, { inset: 0 });
    expect(shape.lines).toEqual([]);
    expect(shape.dots).toEqual([{ x: 100, y: 50 }]);
  });

  it("keeps the extremes inside the box by the inset, and clamps out-of-range values", () => {
    const shape = buildTrendChartShape([100, 0, 150, -20], 300, 100);
    expect(shape.lines).toEqual(["M 0 1 L 100 99 L 200 1 L 300 99"]);
  });

  it("centres a single value and returns nothing for no values", () => {
    expect(buildTrendChartShape([40], 200, 100, { inset: 0 }).dots).toEqual([{ x: 100, y: 60 }]);
    expect(buildTrendChartShape([], 200, 100)).toEqual({ lines: [], areas: [], dots: [] });
    expect(buildTrendChartShape([null, null], 200, 100)).toEqual({
      lines: [],
      areas: [],
      dots: [],
    });
  });
});

describe("bucketTrend", () => {
  const key = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
  // `adherence` is the percent of `expected` that was credited, so the
  // fixtures read as they always did; the function is handed the exact pair.
  const days = (n: number, of: (i: number) => { expected: number; adherence: number }) =>
    Array.from({ length: n }, (_, i) => {
      const { expected, adherence } = of(i);
      return { date: key(i), expectedExact: expected, credited: (adherence / 100) * expected };
    });

  it("keeps one point per day up to the limit, with a gap where nothing was expected", () => {
    const plan = bucketTrend(
      days(DAILY_TREND_LIMIT, (i) => ({ expected: i === 1 ? 0 : 1, adherence: 50 })),
    );
    expect(plan.size).toBe(1);
    expect(plan.points).toHaveLength(DAILY_TREND_LIMIT);
    expect(plan.points[0]).toEqual({ from: "2026-01-01", to: "2026-01-01", value: 50 });
    expect(plan.points[1].value).toBeNull();
  });

  it("pools by week one day past the limit, and the last week may be short", () => {
    const plan = bucketTrend(days(DAILY_TREND_LIMIT + 1, () => ({ expected: 1, adherence: 100 })));
    expect(plan.size).toBe(7);
    expect(plan.points).toHaveLength(14);
    expect(plan.points[0]).toEqual({ from: "2026-01-01", to: "2026-01-07", value: 100 });
    expect(plan.points[13]).toEqual({ from: "2026-04-02", to: "2026-04-03", value: 100 });
  });

  it("weights a week by what each day expected, not by the day", () => {
    // Six days expecting 1 at 100% and one day expecting 4 at 0%: 6 of 10
    // doses, where a plain mean of the days would say 86%.
    const plan = bucketTrend(
      days(7, (i) => (i === 3 ? { expected: 4, adherence: 0 } : { expected: 1, adherence: 100 })),
      6,
    );
    expect(plan.points.map((p) => p.value)).toEqual([60]);
  });

  it("leaves a day expecting nothing out of its week, and a week of them is a gap", () => {
    const plan = bucketTrend(
      days(14, (i) => ({ expected: i === 0 ? 2 : 0, adherence: i === 0 ? 50 : 0 })),
      6,
    );
    expect(plan.points.map((p) => p.value)).toEqual([50, null]);
  });

  it("scores a weekly medication taken every week 100%, not a seventh", () => {
    // What the series emits for one dose every 168 hours: a seventh of a dose
    // expected each day, and the dose day credited whole. Summed over the
    // week that is 1 of 1. Rebuilt from the rounded display fields (expected
    // 0.1, the dose day capped at 100%) it was 10 over 0.7, a flat 14%.
    const plan = bucketTrend(
      days(14, () => ({ expected: 1 / 7, adherence: 0 })).map((d, i) => ({
        ...d,
        credited: i % 7 === 2 ? 1 : 0,
      })),
      6,
    );
    expect(plan.points.map((p) => p.value)).toEqual([100, 100]);
  });

  it("caps a week at 100 when its credit runs past what it expected", () => {
    // A dose every 48 hours, taken on four of a week's days: 4 credited over
    // 3.5 expected.
    const plan = bucketTrend(
      days(7, () => ({ expected: 0.5, adherence: 0 })).map((d, i) => ({
        ...d,
        credited: i % 2 === 0 ? 1 : 0,
      })),
      6,
    );
    expect(plan.points.map((p) => p.value)).toEqual([100]);
  });

  it("scores a single day on its day-attributable medications when it has any", () => {
    // A missed daily tablet (0 of 1) beside a weekly injection taken (1 of a
    // seventh): pooled, the day read 88%.
    const day = {
      date: key(0),
      credited: 1,
      expectedExact: 1 + 1 / 7,
      attributable: { credited: 0, expected: 1 },
    };
    expect(dayScore(day)).toEqual({ credited: 0, expected: 1 });
    expect(bucketTrend([day]).points[0].value).toBe(0);
    // Nothing attributable that day: the full pair is all there is.
    expect(dayScore({ ...day, attributable: { credited: 0, expected: 0 } })).toEqual({
      credited: 1,
      expected: 1 + 1 / 7,
    });
    expect(dayScore({ credited: 1, expectedExact: 2 })).toEqual({ credited: 1, expected: 2 });
  });

  it("sums everything once days are pooled into weeks", () => {
    // Over a week the sparse medication's sevenths add up to its one dose,
    // so the week is scored on the full pair: 6 tablets + 1 injection of 8.
    const week = Array.from({ length: DAILY_TREND_LIMIT + 1 }, (_, i) => ({
      date: key(i),
      credited: i === 0 ? 1 : i < 7 ? 1 : 0,
      expectedExact: i < 7 ? 1 + 1 / 7 : 0,
      attributable: { credited: i === 0 ? 0 : i < 7 ? 1 : 0, expected: i < 7 ? 1 : 0 },
    }));
    expect(bucketTrend(week).points[0].value).toBe(88);
  });

  it("returns no points for an empty series", () => {
    expect(bucketTrend([])).toEqual({ size: 1, points: [] });
  });
});

describe("trendIsDrawn", () => {
  const key = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
  const series = (length: number, expecting: number[]) =>
    Array.from({ length }, (_, i) => ({
      date: key(i),
      credited: expecting.includes(i) ? 1 : 0,
      expectedExact: expecting.includes(i) ? 1 : 0,
    }));

  it("needs two measured points, which daily is two days expecting a dose", () => {
    expect(trendIsDrawn(bucketTrend(series(30, [3])))).toBe(false);
    expect(trendIsDrawn(bucketTrend(series(30, [3, 4])))).toBe(true);
  });

  it("counts weeks, not days, once the series is pooled", () => {
    // Two days expecting a dose in the SAME week are one point: no line.
    const oneWeek = bucketTrend(series(DAILY_TREND_LIMIT + 1, [3, 4]));
    expect(measuredTrendValues(oneWeek)).toEqual([100]);
    expect(trendIsDrawn(oneWeek)).toBe(false);
    expect(trendIsDrawn(bucketTrend(series(DAILY_TREND_LIMIT + 1, [3, 10])))).toBe(true);
  });
});

describe("trendSpansYears", () => {
  const plan = (from: string, to: string) =>
    bucketTrend([
      { date: from, credited: 1, expectedExact: 1 },
      { date: to, credited: 1, expectedExact: 1 },
    ]);

  it("is true only when the first and last day are in different years", () => {
    expect(trendSpansYears(plan("2025-12-31", "2026-01-01"))).toBe(true);
    expect(trendSpansYears(plan("2026-01-01", "2026-12-31"))).toBe(false);
    expect(trendSpansYears(bucketTrend([]))).toBe(false);
  });
});
