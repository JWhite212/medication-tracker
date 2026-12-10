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
