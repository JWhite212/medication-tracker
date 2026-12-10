/**
 * Path generation for the analytics page's "Adherence over time" chart.
 *
 * Pure and separate from `TrendChart.svelte` so it is unit-testable, the same
 * split as `buildSparklineShape`. It differs from the sparkline in two ways
 * that are the point of having it:
 *
 * - **A fixed scale.** The sparkline stretches whatever range it is given
 *   over its full height, which is right for a shape and wrong for a chart
 *   with an axis: a week of 96–100% would draw the same cliff as 0–100%.
 *   Here `min`/`max` are stated and a value keeps its place between them.
 * - **Gaps.** A `null` is a day with nothing to measure (no dose was expected)
 *   and the line breaks there rather than dropping to zero, which would draw
 *   a day off as a day missed.
 */

export type TrendChartShape = {
  /** One path per unbroken run of two or more values. */
  lines: string[];
  /** The same runs, closed down to the baseline. */
  areas: string[];
  /** A value with a gap on both sides has no line to belong to. */
  dots: { x: number; y: number }[];
};

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

export function buildTrendChartShape(
  values: readonly (number | null)[],
  width: number,
  height: number,
  { min = 0, max = 100, inset = 1 }: { min?: number; max?: number; inset?: number } = {},
): TrendChartShape {
  const shape: TrendChartShape = { lines: [], areas: [], dots: [] };
  if (values.length === 0 || max <= min) return shape;

  // One value sits in the middle; otherwise the first and last touch the edges.
  const xOf = (i: number) =>
    round(values.length === 1 ? width / 2 : (i * width) / (values.length - 1));
  // `inset` keeps a stroke at the top or bottom value inside the box.
  const yOf = (v: number) => {
    const clamped = Math.min(max, Math.max(min, v));
    return round(height - inset - ((clamped - min) / (max - min)) * (height - inset * 2));
  };

  let run: Array<readonly [number, number]> = [];
  const flush = () => {
    if (run.length === 1) {
      shape.dots.push({ x: run[0][0], y: run[0][1] });
    } else if (run.length > 1) {
      const line = run.map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x} ${y}`).join(" ");
      shape.lines.push(line);
      shape.areas.push(`${line} L ${run[run.length - 1][0]} ${height} L ${run[0][0]} ${height} Z`);
    }
    run = [];
  };

  values.forEach((value, i) => {
    if (value === null || !Number.isFinite(value)) flush();
    else run.push([xOf(i), yOf(value)] as const);
  });
  flush();

  return shape;
}

/** Longest series drawn one point per day. Past it, days are pooled by week. */
export const DAILY_TREND_LIMIT = 92;

export type TrendPoint = { from: string; to: string; value: number | null };
export type TrendPlan = { size: 1 | 7; points: TrendPoint[] };

/**
 * One point per day up to `DAILY_TREND_LIMIT` days, one per seven days beyond
 * it: a year of daily points on a phone is a solid block, not a line.
 *
 * A point's value is its days' credited doses over their expected doses, both
 * summed UNROUNDED and capped at 100: the week's own taken-over-expected, so
 * a day expecting one dose cannot outvote a day expecting three. A day
 * expecting nothing adds nothing, and a week of such days is `null` (a gap),
 * never 0%. Weeks count from the first day of the series, so the last one may
 * be short.
 *
 * It used to rebuild the credit as `adherence * expected` from the two
 * ROUNDED display fields. A weekly medication expects a seventh of a dose a
 * day, which rounds to 0.1, and its dose day is capped at 100%: seven days
 * summed to 10 over 0.7 and every fully-taken week drew 14%.
 */
/** A day's unrounded credit, as `getDailyAdherenceSeries` emits it. */
export type DayCredit = {
  credited: number;
  expectedExact: number;
  /** The same pair over only the medications whose doses belong to a day. */
  attributable?: { credited: number; expected: number };
};

/**
 * What ONE day is scored on. A medication on an interval longer than a day
 * expects a fraction of a dose daily and is credited its whole dose on the
 * day it is taken; pooled into a single day that surplus paid for another
 * medication's miss, so a missed daily tablet on injection day read 88%, the
 * same as a day with the tablet taken. A single day is therefore scored on
 * the day-attributable medications alone whenever there are any. With none
 * (only sparse medications) the full pair is all there is.
 */
export function dayScore(day: DayCredit): { credited: number; expected: number } {
  if (day.attributable && day.attributable.expected > 0) return day.attributable;
  return { credited: day.credited, expected: day.expectedExact };
}

export function bucketTrend(
  series: readonly (DayCredit & { date: string })[],
  limit: number = DAILY_TREND_LIMIT,
): TrendPlan {
  const size = series.length > limit ? 7 : 1;
  const points: TrendPoint[] = [];
  for (let start = 0; start < series.length; start += size) {
    const days = series.slice(start, start + size);
    let expected = 0;
    let credited = 0;
    for (const day of days) {
      // One day alone is scored as a day; a week sums everything, because
      // over seven days a sparse medication's seventh-a-day adds up to the
      // dose it really expects.
      const scored =
        size === 1 ? dayScore(day) : { credited: day.credited, expected: day.expectedExact };
      expected += scored.expected;
      credited += scored.credited;
    }
    points.push({
      from: days[0].date,
      to: days[days.length - 1].date,
      value: expected > 0 ? Math.min(100, Math.round((credited / expected) * 100)) : null,
    });
  }
  return { size, points };
}

/** A plan's points that measured something, in order: the gaps left out. */
export function measuredTrendValues(plan: TrendPlan): number[] {
  return plan.points.flatMap((p) => (p.value === null ? [] : [p.value]));
}

/**
 * Whether "Adherence over time" is drawn at all: it needs two measured POINTS
 * to be a line. `TrendChart` renders on this and the analytics page offers
 * its jump link on this, so the link cannot point at a section that is not
 * there. The page used to count DAYS expecting a dose instead, and past
 * `DAILY_TREND_LIMIT` two such days in one week are a single point.
 */
export function trendIsDrawn(plan: TrendPlan): boolean {
  return measuredTrendValues(plan).length > 1;
}

/**
 * Whether the chart's date labels need the year: only when its first and
 * last civil days fall in different calendar years. Without it the 1y preset
 * read "from 10 Dec to 10 Dec".
 */
export function trendSpansYears(plan: TrendPlan): boolean {
  if (plan.points.length === 0) return false;
  const first = plan.points[0].from;
  const last = plan.points[plan.points.length - 1].to;
  return first.slice(0, 4) !== last.slice(0, 4);
}
