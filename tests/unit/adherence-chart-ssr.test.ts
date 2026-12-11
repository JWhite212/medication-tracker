// @vitest-environment node
import { describe, it, expect } from "vitest";
import { render } from "svelte/server";
import AdherenceChart from "$lib/components/AdherenceChart.svelte";
import { ssrDocument } from "./helpers/axe-ssr";
import { textOf } from "./helpers/dom-names";

/**
 * The per-medication card prints a percentage and a fraction. The percentage
 * is scored on finished days only, so the fraction must be the same pair:
 * live, a dose taken today read "0% · 1 / 6 doses", and a range of just today
 * read "0% · 2 / 0 doses".
 */
const stat = (over: Record<string, unknown>) => ({
  medicationId: "m1",
  medicationName: "Tadalafil",
  colour: "#6366f1",
  adherence: 0,
  doseCount: 0,
  expectedTotal: 0,
  ...over,
});
// Parsed, not stripped with a regex: the card's text is read off a real DOM.
const text = (over: Record<string, unknown>, trends: unknown[] = []) =>
  textOf(
    ssrDocument(render(AdherenceChart, { props: { stats: [stat(over)], trends } as never }).body)
      .body,
  );

describe("the per-medication adherence card", () => {
  it("prints the scored pair, and names the doses not scored yet beside it", () => {
    const out = text({ adherence: 43.3, doseCount: 40, scoredTakenEvents: 39, expectedTotal: 90 });
    expect(out).toContain("43.3%");
    expect(out).toContain("39 / 90 doses · 1 more, counted once the day is over");
    expect(out).not.toContain("40 / 90");
  });

  it("adds nothing when every dose is scored", () => {
    const out = text({ adherence: 50, doseCount: 3, scoredTakenEvents: 3, expectedTotal: 6 });
    expect(out).toContain("3 / 6 doses");
    expect(out).not.toContain("more");
  });

  it("falls back to the dose count for a caller without scored figures", () => {
    expect(text({ adherence: 50, doseCount: 3, expectedTotal: 6 })).toContain("3 / 6 doses");
  });

  it("shows a dash, not 0% and not a trend, when nothing was expected yet", () => {
    const out = text({ doseCount: 2, scoredTakenEvents: 0 }, [
      { medicationId: "m1", trend: { direction: "down", percent: 100 } },
    ]);
    expect(out).toContain("\u2014");
    expect(out).not.toContain("0%");
    expect(out).not.toContain("\u2193");
    // Not "nothing scheduled yet": the same line is a medication that
    // stopped before the period.
    expect(out).toContain("No doses expected in the days counted · 2 doses taken");
    expect(out).not.toContain("/ 0");
  });

  it("still shows a real 0% when doses were expected", () => {
    const out = text({ doseCount: 0, scoredTakenEvents: 0, expectedTotal: 6 });
    expect(out).toContain("0%");
    expect(out).toContain("0 / 6 doses");
  });
});
