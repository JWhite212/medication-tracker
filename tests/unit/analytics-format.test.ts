import { describe, it, expect } from "vitest";
import {
  changeLabel,
  dayKeyLabel,
  dayRangeLabel,
  gridLevel,
  offsetPhrase,
  plural,
  signed,
} from "$lib/utils/analytics-format";

describe("analytics wording", () => {
  it("labels a day key as that same date, in the account's date format", () => {
    expect(dayKeyLabel("2026-10-05", "DD/MM/YYYY")).toBe("5 Oct");
    expect(dayKeyLabel("2026-10-05", "MM/DD/YYYY")).toBe("Oct 5");
    expect(dayKeyLabel("2026-10-05", "YYYY-MM-DD")).toBe("2026-10-05");
  });

  it("names a run by both ends, or once when it is a single day", () => {
    expect(dayRangeLabel("2026-10-05", "2026-10-07", "DD/MM/YYYY")).toBe("5 Oct – 7 Oct");
    expect(dayRangeLabel("2026-10-05", "2026-10-05", "DD/MM/YYYY")).toBe("5 Oct");
  });

  it("signs a change with a real minus", () => {
    expect([3, -2, 0].map(signed)).toEqual(["+3", "−2", "0"]);
  });

  it("says an offset in words", () => {
    expect([0, 12, -7, 75, -120].map(offsetPhrase)).toEqual([
      "on time",
      "12 min late",
      "7 min early",
      "1h 15m late",
      "2h early",
    ]);
  });

  it("reports a change only when both sides were measured", () => {
    expect(changeLabel({ unit: "count", current: 12, previous: 9 })).toBe("+3");
    expect(changeLabel({ unit: "percent", current: 80, previous: 84 })).toBe("−4 pts");
    expect(changeLabel({ unit: "percent", current: null, previous: 84 })).toBeNull();
    expect(changeLabel({ unit: "count", current: 12, previous: null })).toBeNull();
  });

  it("grades a grid cell by its share of the busiest", () => {
    expect([0, 1, 5, 6, 10, 15, 16, 20].map((c) => gridLevel(c, 20))).toEqual([
      0, 1, 1, 2, 2, 3, 4, 4,
    ]);
    expect(gridLevel(3, 0)).toBe(0);
  });

  it("pluralises", () => {
    expect([plural(1, "dose"), plural(2, "dose"), plural(0, "day")]).toEqual([
      "1 dose",
      "2 doses",
      "0 days",
    ]);
  });
});
