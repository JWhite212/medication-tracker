import { describe, it, expect, vi } from "vitest";

// composeAnalyticsPageData is pure; unusedDb throws if anything reaches the db.
vi.mock("$lib/server/db", async () => (await import("./helpers/fake-db")).unusedDb);

import {
  composeAnalyticsPageData,
  type AnalyticsCompositionInputs,
} from "$lib/server/analytics/page-data";
import { buildInsights, type InsightInputs } from "$lib/server/analytics";
import type { DoseEvent } from "$lib/server/analytics/detail";
import { shiftDayKey } from "$lib/utils/time";
import { emptyDetail, emptyDetailInputs, seriesDay } from "./helpers/analytics-detail-fixture";

type Inputs = AnalyticsCompositionInputs;
type Stat = Inputs["medStats"][number];

const stat = (over: Partial<Stat>): Stat =>
  ({
    medicationId: "m1",
    medicationName: "Ramipril",
    colour: "#111111",
    takenEvents: 0,
    takenQuantity: 0,
    skippedEvents: 0,
    expectedTotal: 0,
    adherence: 0,
    ...over,
  }) as Stat;

let seq = 0;
const dose = (over: Partial<DoseEvent> & { takenAt: Date }): DoseEvent => ({
  id: `d${(seq += 1)}`,
  medicationId: "m1",
  quantity: 1,
  status: "taken",
  sideEffects: null,
  ...over,
});

function compose(over: Partial<Inputs> = {}) {
  return composeAnalyticsPageData({
    timezone: "UTC",
    period: 30,
    customRange: undefined,
    fromParam: null,
    toParam: null,
    medicationIds: undefined,
    medicationOptions: [],
    dailyCounts: [],
    medStats: [],
    hourly: [],
    dayOfWeek: [],
    sideEffects: { frequency: [], byMedication: [] },
    dailyAdherence: [],
    statusBreakdown: {},
    scheduleVariance: null,
    schedulesByMed: new Map(),
    prevDailyCounts: [],
    prevMedStats: [],
    refillForecast: [],
    ...emptyDetailInputs,
    ...over,
  } as unknown as Inputs);
}

describe("the detail payload", () => {
  it("is the shared empty fixture when there is nothing to describe", () => {
    // Holds tests/unit/helpers/analytics-detail-fixture.ts to the composer.
    expect(compose().detail).toEqual(emptyDetail);
  });

  it("tells the comparison card a preset from a custom range, with each one's days", () => {
    expect(compose({ period: 7 }).detail.comparisonWindow).toEqual({ kind: "preset", days: 7 });
    // 1-10 June in Auckland: local midnights, the end exclusive.
    const custom = compose({
      timezone: "Pacific/Auckland",
      period: 7,
      customRange: { from: new Date("2026-05-31T12:00:00Z"), to: new Date("2026-06-10T12:00:00Z") },
    });
    expect(custom.detail.comparisonWindow).toEqual({ kind: "custom", days: 10 });
  });

  it("drops a medication stopped before the window from stock, by the window's start", () => {
    const medicationFacts = [
      {
        id: "m1",
        name: "Ramipril",
        colour: "#111111",
        isArchived: true,
        startedAt: new Date("2024-01-01T00:00:00Z"),
        endedAt: null,
        archivedAt: new Date("2025-06-01T00:00:00Z"),
        inventoryCount: 12,
      },
    ];
    const window = { from: new Date("2026-01-01T00:00:00Z"), to: null };
    expect(compose({ medicationFacts, window }).detail.stock).toEqual([]);
    // The same medication under a window that reaches back past its archiving.
    const earlier = { from: new Date("2025-05-01T00:00:00Z"), to: null };
    expect(
      compose({ medicationFacts, window: earlier }).detail.stock.map((e) => e.medicationId),
    ).toEqual(["m1"]);
  });

  it("says adherence does not apply when nothing was expected", () => {
    // An as-needed-only account: stats exist for the every-medication call
    // only, and the scheduled list is empty.
    const page = compose({ allMedStats: [stat({ takenEvents: 4, takenQuantity: 4 })] });
    expect(page.detail.adherenceApplies).toBe(false);
    expect(page.detail.comparison.find((r) => r.key === "adherence")?.current).toBeNull();
    expect(
      compose({ medStats: [stat({ expectedTotal: 30, adherence: 90 })] }).detail.adherenceApplies,
    ).toBe(true);
  });

  it("compares the two windows row by row", () => {
    const page = compose({
      dailyCounts: [
        { date: "2026-06-02", count: 2 },
        { date: "2026-06-01", count: 1 },
      ],
      prevDailyCounts: [{ date: "2026-05-01", count: 5 }],
      medStats: [stat({ expectedTotal: 30, adherence: 80 })],
      prevMedStats: [stat({ expectedTotal: 30, adherence: 60 })],
      doseEvents: [
        dose({ takenAt: new Date("2026-06-01T08:00:00Z"), status: "skipped" }),
        dose({
          takenAt: new Date("2026-06-01T08:00:00Z"),
          sideEffects: [
            { name: "Nausea", severity: "mild" },
            { name: "Headache", severity: "mild" },
          ],
        }),
        // A side effect on a skipped row is not one logged against a dose taken.
        dose({
          takenAt: new Date("2026-06-02T08:00:00Z"),
          status: "skipped",
          sideEffects: [{ name: "Nausea", severity: "mild" }],
        }),
      ],
      prevDoseEvents: [dose({ takenAt: new Date("2026-05-01T08:00:00Z"), status: "skipped" })],
    });
    expect(page.detail.hasPrevious).toBe(true);
    expect(page.detail.comparison.map((r) => [r.key, r.current, r.previous])).toEqual([
      ["doses", 3, 5],
      ["adherence", 80, 60],
      ["active-days", 2, 1],
      ["skipped", 2, 1],
      ["side-effects", 2, 0],
    ]);
  });

  it("leaves the previous column unmeasured when that window is empty", () => {
    const page = compose({ dailyCounts: [{ date: "2026-06-01", count: 1 }] });
    expect(page.detail.hasPrevious).toBe(false);
    expect(page.detail.comparison.map((r) => r.previous)).toEqual([null, null, null, null, null]);
  });

  it("lists as-needed use with a weekly rate and the previous window's count", () => {
    const dailyAdherence = Array.from({ length: 14 }, (_, i) =>
      seriesDay(shiftDayKey("2026-06-01", i), 0, 0),
    );
    const page = compose({
      dailyAdherence,
      allMedStats: [
        stat({
          medicationId: "prn",
          medicationName: "Paracetamol",
          takenEvents: 3,
          takenQuantity: 6,
        }),
        stat({ medicationId: "idle", medicationName: "Unused" }),
        stat({ expectedTotal: 14, takenEvents: 14, takenQuantity: 14, adherence: 100 }),
      ],
      medStats: [stat({ expectedTotal: 14, takenEvents: 14, takenQuantity: 14, adherence: 100 })],
      doseEvents: [
        dose({ medicationId: "prn", takenAt: new Date("2026-06-02T10:00:00Z"), quantity: 2 }),
        dose({ medicationId: "prn", takenAt: new Date("2026-06-02T18:00:00Z"), quantity: 2 }),
        dose({ medicationId: "prn", takenAt: new Date("2026-06-09T10:00:00Z"), quantity: 2 }),
      ],
      prevDoseEvents: [
        dose({ medicationId: "prn", takenAt: new Date("2026-05-20T10:00:00Z") }),
        dose({ medicationId: "prn", takenAt: new Date("2026-05-21T10:00:00Z"), status: "skipped" }),
      ],
    });
    expect(page.detail.asNeeded).toEqual([
      {
        medicationId: "prn",
        medicationName: "Paracetamol",
        colour: "#111111",
        takenEvents: 3,
        takenQuantity: 6,
        activeDays: 2,
        // 3 doses over 14 days.
        perWeek: 1.5,
        previousTaken: 1,
        lastTakenAt: new Date("2026-06-09T10:00:00Z"),
        spark: [0, 2, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
      },
    ]);
    // The scheduled medication is in the detail list but not the as-needed one.
    expect(page.detail.medications.map((m) => [m.medicationId, m.kind])).toEqual([
      ["prn", "as-needed"],
      ["m1", "scheduled"],
    ]);
  });

  it("leaves today out of the weekday figures, by the key it is handed", () => {
    // Thursday 4 June: 1 of 2 so far. The Thursday before: 2 of 2.
    const dailyAdherence = [seriesDay("2026-05-28", 2, 2), seriesDay("2026-06-04", 2, 1)];
    const thursday = (todayKey: string) =>
      compose({ dailyAdherence, todayKey }).detail.weekdayAdherence[4];

    expect(thursday("2026-06-04")).toEqual({ dayOfWeek: 4, adherence: 100, days: 1 });
    expect(thursday("2026-06-05")).toEqual({ dayOfWeek: 4, adherence: 75, days: 2 });
  });

  it("says when a medication was left out of the weekday figures", () => {
    const withWeekly = [
      seriesDay("2026-06-01", 1 + 1 / 7, 1, { attributable: { credited: 1, expected: 1 } }),
    ];
    expect(compose({ dailyAdherence: withWeekly }).detail.weekdayAdherenceOmits).toBe(true);
    expect(
      compose({ dailyAdherence: [seriesDay("2026-06-01", 1, 1)] }).detail.weekdayAdherenceOmits,
    ).toBe(false);
  });

  it("gives no weekly rate for a window shorter than a week", () => {
    const page = compose({
      dailyAdherence: [seriesDay("2026-06-01", 0, 0, { doseCount: 1 })],
      allMedStats: [stat({ takenEvents: 1, takenQuantity: 1 })],
      doseEvents: [dose({ takenAt: new Date("2026-06-01T10:00:00Z") })],
    });
    expect(page.detail.asNeeded[0].perWeek).toBeNull();
  });

  it("hands the timing median to the insights", () => {
    const takenAt = (day: number) => new Date(Date.UTC(2026, 5, day, 8, 40));
    const page = compose({
      schedulesByMed: new Map([
        ["m1", [{ scheduleKind: "fixed_time", timeOfDay: "08:00", daysOfWeek: null }]],
      ]) as unknown as Inputs["schedulesByMed"],
      doseEvents: [1, 2, 3, 4, 5].map((day) => dose({ takenAt: takenAt(day) })),
    });
    expect(page.detail.timing?.medianOffsetMinutes).toBe(40);
    expect(page.insights.map((i) => i.id)).toContain("timing-offset");
  });
});

describe("the timing insight", () => {
  const base: InsightInputs = {
    totalDoses: 0,
    prevTotalDoses: 0,
    avgAdherence: 0,
    prevAvgAdherence: 0,
    medStats: [],
    dayOfWeek: [],
    hourly: [],
    sideEffectsCount: 0,
    topSideEffect: null,
    refillCriticalCount: 0,
    streak: 0,
  };
  const texts = (timing: InsightInputs["timing"]) =>
    buildInsights({ ...base, timing }).map((i) => i.text);

  it("states which side of the scheduled time doses fall, with no advice", () => {
    expect(texts({ medianOffsetMinutes: 40, sampleSize: 5 })).toEqual([
      "Doses are typically logged 40 min after their scheduled time",
    ]);
    expect(texts({ medianOffsetMinutes: -25, sampleSize: 9 })).toEqual([
      "Doses are typically logged 25 min before their scheduled time",
    ]);
  });

  it("says nothing inside the on-time band, on a thin sample, or unmeasured", () => {
    expect(texts({ medianOffsetMinutes: 15, sampleSize: 50 })).toEqual([]);
    expect(texts({ medianOffsetMinutes: 90, sampleSize: 4 })).toEqual([]);
    expect(texts(null)).toEqual([]);
    expect(texts(undefined)).toEqual([]);
  });
});
