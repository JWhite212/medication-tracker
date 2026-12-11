import { describe, it, expect } from "vitest";
import {
  changeLabel,
  dayKeyLabel,
  dayRangeLabel,
  gridLevel,
  needsYear,
  unscoredNote,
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

  it("gives a run its years when it crosses one or is not in this one", () => {
    // On the 1y preset "28 Dec – 3 Jan" did not say which.
    const run = (today?: string) => dayRangeLabel("2025-12-28", "2026-01-03", "DD/MM/YYYY", today);
    expect(run()).toBe("28 Dec 2025 – 3 Jan 2026");
    expect(run("2026-06-01")).toBe("28 Dec 2025 – 3 Jan 2026");
    // Inside one year: bare when that year is this one, dated when it is not.
    const within = (today?: string) =>
      dayRangeLabel("2026-10-05", "2026-10-07", "DD/MM/YYYY", today);
    expect(within("2026-12-01")).toBe("5 Oct – 7 Oct");
    expect(within("2027-01-02")).toBe("5 Oct 2026 – 7 Oct 2026");
    expect(dayRangeLabel("2026-10-05", "2026-10-05", "DD/MM/YYYY", "2027-01-02")).toBe(
      "5 Oct 2026",
    );
  });

  it("needs a year only when the dates and today are not all in one", () => {
    expect(needsYear(["2026-01-01", "2026-12-31"])).toBe(false);
    expect(needsYear(["2025-12-31", "2026-01-01"])).toBe(true);
    expect(needsYear(["2026-03-01"], "2026-12-31")).toBe(false);
    expect(needsYear(["2026-03-01"], "2027-01-01")).toBe(true);
    expect(needsYear([])).toBe(false);
  });

  it("names doses not scored yet, and says nothing when there are none", () => {
    expect(unscoredNote(2)).toBe(" · 2 more, counted once the day is over");
    expect([0, -1].map(unscoredNote)).toEqual(["", ""]);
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
