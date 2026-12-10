import { describe, it, expect } from "vitest";
import { buildTrendChartShape } from "$lib/utils/trend-chart";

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
