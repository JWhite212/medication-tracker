import { describe, it, expect, vi } from "vitest";

// This module imports `db` but must never reach it. unusedDb THROWS on any
// property access, so an accidental query fails loudly instead of silently
// returning [] — do not "upgrade" this to createFakeDb().
vi.mock("$lib/server/db", async () => (await import("./helpers/fake-db")).unusedDb);

import {
  calculateStreak,
  calculateAdherence,
  calculateOveruse,
  calculateTrend,
  buildInsights,
  expectedOnDayFor,
  expectedOnWeekdaysFor,
  expectedPerDayFor,
  expectedUniformPerDayFor,
  expectedPerDayForSchedules,
  isDayAttributable,
  resolveMedicationFilter,
} from "$lib/server/analytics";
import type { InsightInputs } from "$lib/server/analytics";
import type { MedicationSchedule } from "$lib/server/schedules";
import { REORDER_SOON } from "$lib/utils/dashboard-copy";

const baseInputs: InsightInputs = {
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

describe("calculateStreak", () => {
  it("returns 0 for empty dates", () => {
    expect(calculateStreak([])).toBe(0);
  });

  it("counts consecutive days ending today", () => {
    const today = new Date();
    const dates = [
      today.toISOString().split("T")[0],
      new Date(today.getTime() - 86400000).toISOString().split("T")[0],
      new Date(today.getTime() - 2 * 86400000).toISOString().split("T")[0],
    ];
    expect(calculateStreak(dates)).toBe(3);
  });

  it("breaks on gap", () => {
    const today = new Date();
    const dates = [
      today.toISOString().split("T")[0],
      new Date(today.getTime() - 3 * 86400000).toISOString().split("T")[0],
    ];
    expect(calculateStreak(dates)).toBe(1);
  });
});

describe("calculateAdherence", () => {
  it("returns 100% when all doses taken", () => {
    expect(calculateAdherence(7, 7)).toBe(100);
  });

  it("returns correct percentage", () => {
    expect(calculateAdherence(5, 7)).toBeCloseTo(71.4, 0);
  });

  it("returns 0 for no expected doses", () => {
    expect(calculateAdherence(0, 0)).toBe(0);
  });

  it("caps at 100% when taken exceeds expected", () => {
    expect(calculateAdherence(10, 7)).toBe(100);
    expect(calculateAdherence(20, 1)).toBe(100);
  });
});

describe("calculateOveruse", () => {
  it("is 0 when taken does not exceed expected", () => {
    expect(calculateOveruse(0, 0)).toBe(0);
    expect(calculateOveruse(5, 7)).toBe(0);
    expect(calculateOveruse(7, 7)).toBe(0);
  });

  it("reports overflow as a percentage above 100% adherence", () => {
    // 10 taken / 7 expected = 142.9% adherence -> 42.9% overuse
    expect(calculateOveruse(10, 7)).toBeCloseTo(42.9, 0);
    // 14 / 7 = 200% adherence -> 100% overuse
    expect(calculateOveruse(14, 7)).toBe(100);
  });

  it("returns 0 when expected is 0 (avoid divide-by-zero)", () => {
    expect(calculateOveruse(5, 0)).toBe(0);
  });
});

describe("calculateTrend", () => {
  it("returns up when current exceeds previous", () => {
    const result = calculateTrend(100, 80);
    expect(result.direction).toBe("up");
    expect(result.percent).toBe(25);
  });

  it("returns down when current is less than previous", () => {
    const result = calculateTrend(60, 80);
    expect(result.direction).toBe("down");
    expect(result.percent).toBe(25);
  });

  it("returns flat when both are zero", () => {
    const result = calculateTrend(0, 0);
    expect(result.direction).toBe("flat");
    expect(result.percent).toBe(0);
  });

  it("returns flat when values are equal", () => {
    const result = calculateTrend(50, 50);
    expect(result.direction).toBe("flat");
    expect(result.percent).toBe(0);
  });

  it("returns up 100% when previous is zero and current is positive", () => {
    const result = calculateTrend(10, 0);
    expect(result.direction).toBe("up");
    expect(result.percent).toBe(100);
  });

  it("returns down 100% when current drops to zero", () => {
    const result = calculateTrend(0, 50);
    expect(result.direction).toBe("down");
    expect(result.percent).toBe(100);
  });

  it("rounds percent to nearest integer", () => {
    const result = calculateTrend(10, 3);
    expect(result.direction).toBe("up");
    expect(result.percent).toBe(233);
  });
});

describe("buildInsights", () => {
  it("returns empty array when there is no data", () => {
    expect(buildInsights(baseInputs)).toEqual([]);
  });

  it("emits adherence-trend when previous data exists and delta exceeds 5", () => {
    const insights = buildInsights({
      ...baseInputs,
      avgAdherence: 80,
      prevAvgAdherence: 65,
      medStats: [
        { medicationName: "A", adherence: 80, expectedTotal: 30 },
        { medicationName: "B", adherence: 80, expectedTotal: 30 },
      ],
    });
    expect(insights.find((i) => i.id === "adherence-trend")).toMatchObject({
      signal: "up",
      text: expect.stringContaining("improved 15%"),
    });
  });

  it("signals a decline as down", () => {
    const insights = buildInsights({
      ...baseInputs,
      avgAdherence: 60,
      prevAvgAdherence: 80,
      medStats: [
        { medicationName: "A", adherence: 80, expectedTotal: 30 },
        { medicationName: "B", adherence: 80, expectedTotal: 30 },
      ],
    });
    expect(insights.find((i) => i.id === "adherence-trend")).toMatchObject({
      signal: "down",
      text: expect.stringContaining("declined 20%"),
    });
  });

  it("reports no decline for a period that expected nothing yet", () => {
    // from=to=today: nothing is expected of an unfinished day, so the average
    // is 0 beside a previous 100. It read "declined 100%" under a headline
    // showing a dash.
    const insights = buildInsights({
      ...baseInputs,
      avgAdherence: 0,
      prevAvgAdherence: 100,
      medStats: [
        { medicationName: "A", adherence: 0, expectedTotal: 0 },
        { medicationName: "B", adherence: 0, expectedTotal: 0 },
      ],
    });
    expect(insights.find((i) => i.id === "adherence-trend")).toBeUndefined();
  });

  it("still reports a real fall to 0% when doses were expected", () => {
    const insights = buildInsights({
      ...baseInputs,
      avgAdherence: 0,
      prevAvgAdherence: 100,
      medStats: [
        { medicationName: "A", adherence: 0, expectedTotal: 7 },
        { medicationName: "B", adherence: 0, expectedTotal: 0 },
      ],
    });
    expect(insights.find((i) => i.id === "adherence-trend")).toMatchObject({
      text: expect.stringContaining("declined 100%"),
    });
  });

  it("does not emit adherence-trend when delta is below 5", () => {
    const insights = buildInsights({
      ...baseInputs,
      avgAdherence: 80,
      prevAvgAdherence: 78,
      medStats: [
        { medicationName: "A", adherence: 80, expectedTotal: 30 },
        { medicationName: "B", adherence: 80, expectedTotal: 30 },
      ],
    });
    expect(insights.find((i) => i.id === "adherence-trend")).toBeUndefined();
  });

  it("emits highest and lowest adherence insights when 2+ meds with data", () => {
    const insights = buildInsights({
      ...baseInputs,
      medStats: [
        { medicationName: "Best", adherence: 95, expectedTotal: 30 },
        { medicationName: "Worst", adherence: 50, expectedTotal: 30 },
      ],
    });
    expect(insights.find((i) => i.id === "highest-adherence-med")?.text).toContain("Best");
    expect(insights.find((i) => i.id === "lowest-adherence-med")?.text).toContain("Worst");
  });

  it("does not emit lowest insight when bottom adherence is healthy", () => {
    const insights = buildInsights({
      ...baseInputs,
      medStats: [
        { medicationName: "A", adherence: 95, expectedTotal: 30 },
        { medicationName: "B", adherence: 90, expectedTotal: 30 },
      ],
    });
    expect(insights.find((i) => i.id === "lowest-adherence-med")).toBeUndefined();
  });

  it("emits peak-hour when one hour holds 30%+ of doses", () => {
    const insights = buildInsights({
      ...baseInputs,
      hourly: [
        { hour: 8, count: 5 },
        { hour: 12, count: 1 },
        { hour: 20, count: 1 },
      ],
    });
    expect(insights.find((i) => i.id === "peak-hour")?.text).toContain("08:00");
  });

  it("emits streak when streak >= 3", () => {
    const insights = buildInsights({ ...baseInputs, streak: 7 });
    expect(insights.find((i) => i.id === "streak")?.text).toContain("7 days");
  });

  it("emits worst-day when one DoW has notably fewer doses than the average", () => {
    const insights = buildInsights({
      ...baseInputs,
      dayOfWeek: [
        { dayOfWeek: 0, count: 5 }, // Sun
        { dayOfWeek: 1, count: 5 }, // Mon
        { dayOfWeek: 2, count: 5 }, // Tue
        { dayOfWeek: 3, count: 5 }, // Wed
        { dayOfWeek: 4, count: 5 }, // Thu
        { dayOfWeek: 5, count: 5 }, // Fri
        { dayOfWeek: 6, count: 0 }, // Sat — well below 70% of avg
      ],
    });
    const wd = insights.find((i) => i.id === "worst-day");
    expect(wd).toBeDefined();
    expect(wd?.text).toContain("Saturday");
  });

  it("does not emit worst-day when distribution is roughly even", () => {
    const insights = buildInsights({
      ...baseInputs,
      dayOfWeek: Array.from({ length: 7 }, (_, dow) => ({ dayOfWeek: dow, count: 4 })),
    });
    expect(insights.find((i) => i.id === "worst-day")).toBeUndefined();
  });

  it("leads the refill insight with the refill chip's own Reorder soon, and says the supply runs out", () => {
    expect(
      buildInsights({ ...baseInputs, refillCriticalCount: 1 }).find(
        (i) => i.id === "refill-warning",
      ),
    ).toEqual({
      id: "refill-warning",
      signal: "needs-you",
      lead: REORDER_SOON,
      text: "1 medication runs out within 7 days",
    });
    expect(
      buildInsights({ ...baseInputs, refillCriticalCount: 3 }).find(
        (i) => i.id === "refill-warning",
      )?.text,
    ).toBe("3 medications run out within 7 days");
  });

  it("does not emit refill-warning when refillCriticalCount is 0", () => {
    const insights = buildInsights({ ...baseInputs, refillCriticalCount: 0 });
    expect(insights.find((i) => i.id === "refill-warning")).toBeUndefined();
  });

  it("emits side-effects insight when count >= 3", () => {
    const insights = buildInsights({
      ...baseInputs,
      sideEffectsCount: 5,
      topSideEffect: "Drowsiness",
    });
    expect(insights.find((i) => i.id === "side-effects")?.text).toContain("Drowsiness");
  });

  it("orders needs-you, then down, then up, then info, and slices to 5", () => {
    const insights = buildInsights({
      ...baseInputs,
      avgAdherence: 60,
      prevAvgAdherence: 80,
      medStats: [
        { medicationName: "A", adherence: 95, expectedTotal: 30 },
        { medicationName: "B", adherence: 50, expectedTotal: 30 },
      ],
      hourly: [
        { hour: 8, count: 5 },
        { hour: 12, count: 1 },
      ],
      sideEffectsCount: 4,
      topSideEffect: "Nausea",
      refillCriticalCount: 2,
      streak: 5,
    });
    // Pushed: trend(down) highest(up) lowest(down) peak(info) refill(needs-you) side-effects(info) streak(up).
    expect(insights.map((i) => i.id)).toEqual([
      "refill-warning",
      "adherence-trend",
      "lowest-adherence-med",
      "highest-adherence-med",
      "streak",
    ]);
  });

  // One fixture per rule: buildInsights slices to five, so a single fixture firing all
  // eight would hide three of them.
  const BEST_AND_WORST = [
    { medicationName: "Best", adherence: 95, expectedTotal: 30 },
    { medicationName: "Worst", adherence: 50, expectedTotal: 30 },
  ];
  const ONLY: Record<string, Partial<InsightInputs>> = {
    "highest-adherence-med": { medStats: BEST_AND_WORST },
    "lowest-adherence-med": { medStats: BEST_AND_WORST },
    "worst-day": {
      dayOfWeek: [5, 5, 5, 5, 5, 5, 0].map((count, dayOfWeek) => ({ dayOfWeek, count })),
    },
    "peak-hour": {
      hourly: [
        { hour: 8, count: 5 },
        { hour: 12, count: 1 },
        { hour: 20, count: 1 },
      ],
    },
    "refill-warning": { refillCriticalCount: 2 },
    "side-effects": { sideEffectsCount: 5, topSideEffect: "Drowsiness" },
    streak: { streak: 7 },
  };
  it.each([
    ["highest-adherence-med", "up"],
    ["lowest-adherence-med", "down"],
    ["worst-day", "info"],
    ["peak-hour", "info"],
    ["refill-warning", "needs-you"],
    ["side-effects", "info"],
    ["streak", "up"],
  ] as const)("signals %s as %s", (id, signal) => {
    expect(buildInsights({ ...baseInputs, ...ONLY[id] }).find((i) => i.id === id)?.signal).toBe(
      signal,
    );
  });

  it("gives no other insight a lead-in", () => {
    for (const [id, inputs] of Object.entries(ONLY)) {
      if (id === "refill-warning") continue;
      for (const insight of buildInsights({ ...baseInputs, ...inputs })) {
        expect(insight.lead, insight.id).toBeUndefined();
      }
    }
  });
});

function schedule(overrides: Partial<MedicationSchedule>): MedicationSchedule {
  return {
    id: overrides.id ?? "s1",
    medicationId: overrides.medicationId ?? "m1",
    userId: overrides.userId ?? "u1",
    scheduleKind: overrides.scheduleKind ?? "interval",
    timeOfDay: overrides.timeOfDay ?? null,
    intervalHours: overrides.intervalHours ?? null,
    daysOfWeek: overrides.daysOfWeek ?? null,
    sortOrder: overrides.sortOrder ?? 0,
    createdAt: overrides.createdAt ?? new Date(0),
  } as MedicationSchedule;
}

describe("expectedPerDayForSchedules", () => {
  it("returns 0 for an empty schedule list", () => {
    expect(expectedPerDayForSchedules([])).toBe(0);
  });

  it("treats a PRN row as 0 doses/day", () => {
    expect(expectedPerDayForSchedules([schedule({ scheduleKind: "prn" })])).toBe(0);
  });

  it("computes 24 / intervalHours for an interval row", () => {
    expect(
      expectedPerDayForSchedules([schedule({ scheduleKind: "interval", intervalHours: "8" })]),
    ).toBeCloseTo(3, 5);
  });

  it("ignores an interval row with a non-positive interval", () => {
    expect(
      expectedPerDayForSchedules([schedule({ scheduleKind: "interval", intervalHours: "0" })]),
    ).toBe(0);
  });

  it("counts an interval above the door cap, which is stored data not new input", () => {
    // The 72h bound lives at the write doors. A stored 168 (weekly injection)
    // must still contribute a rate. See Decision 3 in the design doc.
    expect(
      expectedPerDayForSchedules([schedule({ scheduleKind: "interval", intervalHours: "168" })]),
    ).toBeCloseTo(24 / 168, 5);
  });

  it("counts an unrestricted fixed-time row as 1 dose/day", () => {
    expect(
      expectedPerDayForSchedules([schedule({ scheduleKind: "fixed_time", timeOfDay: "09:00" })]),
    ).toBe(1);
  });

  it("scales a fixed-time row by daysOfWeek length / 7", () => {
    expect(
      expectedPerDayForSchedules([
        schedule({
          scheduleKind: "fixed_time",
          timeOfDay: "09:00",
          daysOfWeek: [1, 3, 5],
        }),
      ]),
    ).toBeCloseTo(3 / 7, 5);
  });

  it("sums contributions from heterogeneous schedule rows", () => {
    const total = expectedPerDayForSchedules([
      schedule({ id: "a", scheduleKind: "interval", intervalHours: "12" }),
      schedule({ id: "b", scheduleKind: "fixed_time", timeOfDay: "20:00" }),
      schedule({ id: "c", scheduleKind: "prn" }),
    ]);
    expect(total).toBeCloseTo(2 + 1, 5);
  });
});

describe("expectedOnDayFor", () => {
  const MONDAY = 1;
  const TUESDAY = 2;
  const mondaysAndFridays = schedule({
    scheduleKind: "fixed_time",
    timeOfDay: "09:00",
    daysOfWeek: [1, 5],
  });

  it("counts a weekday-restricted dose on its weekdays and nowhere else", () => {
    expect(expectedOnDayFor([mondaysAndFridays], "scheduled", null, MONDAY)).toBe(1);
    expect(expectedOnDayFor([mondaysAndFridays], "scheduled", null, TUESDAY)).toBe(0);
    // The average rate still spreads it; no window total is built from it.
    expect(expectedPerDayFor([mondaysAndFridays], "scheduled", null)).toBeCloseTo(2 / 7, 10);
  });

  it("splits into a uniform part and a named-weekday part that always sum to it", () => {
    // The headline denominator charges the two halves separately: the
    // uniform part as a rate, the named weekdays as a count of days.
    const cases: [MedicationSchedule[] | undefined, string, string | null][] = [
      [[mondaysAndFridays], "scheduled", null],
      [
        [
          mondaysAndFridays,
          schedule({ scheduleKind: "fixed_time", timeOfDay: "08:00", daysOfWeek: null }),
          schedule({ scheduleKind: "interval", intervalHours: "8" }),
          schedule({ scheduleKind: "prn" }),
        ],
        "scheduled",
        null,
      ],
      [[], "scheduled", "12"],
      [undefined, "as_needed", "12"],
    ];
    for (const [rows, type, legacy] of cases) {
      for (let dow = 0; dow < 7; dow++) {
        expect(
          expectedUniformPerDayFor(rows, type, legacy) + expectedOnWeekdaysFor(rows, dow),
        ).toBeCloseTo(expectedOnDayFor(rows, type, legacy, dow), 10);
      }
    }
    expect(expectedUniformPerDayFor([mondaysAndFridays], "scheduled", null)).toBe(0);
    expect(expectedOnWeekdaysFor([mondaysAndFridays], MONDAY)).toBe(1);
    // All seven days listed is every day: uniform, like null, so the two
    // spellings of one schedule cannot be charged differently.
    const allSeven = schedule({
      scheduleKind: "fixed_time",
      timeOfDay: "09:00",
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    });
    expect(expectedUniformPerDayFor([allSeven], "scheduled", null)).toBe(1);
    expect(expectedOnWeekdaysFor([allSeven], MONDAY)).toBe(0);
    expect(expectedOnDayFor([allSeven], "scheduled", null, MONDAY)).toBe(1);
    // A row with no time of day is not a dose, named weekday or not.
    const timeless = schedule({ scheduleKind: "fixed_time", timeOfDay: null, daysOfWeek: [1] });
    expect(expectedOnWeekdaysFor([timeless], MONDAY)).toBe(0);
  });

  it("counts an unrestricted fixed-time dose every day, null or empty days alike", () => {
    for (const daysOfWeek of [null, []]) {
      const everyDay = schedule({ scheduleKind: "fixed_time", timeOfDay: "09:00", daysOfWeek });
      expect(expectedOnDayFor([everyDay], "scheduled", null, TUESDAY)).toBe(1);
    }
  });

  it("leaves an interval row spread evenly, whatever the weekday", () => {
    const weekly = schedule({ scheduleKind: "interval", intervalHours: "168" });
    expect(expectedOnDayFor([weekly], "scheduled", null, MONDAY)).toBeCloseTo(1 / 7, 10);
    expect(expectedOnDayFor([weekly], "scheduled", null, TUESDAY)).toBeCloseTo(1 / 7, 10);
  });

  it("keeps expectedPerDayFor's guards: PRN rows, the legacy column, the scheduled gate", () => {
    expect(expectedOnDayFor([schedule({ scheduleKind: "prn" })], "scheduled", "8", MONDAY)).toBe(0);
    expect(expectedOnDayFor(undefined, "scheduled", "8", MONDAY)).toBe(3);
    expect(expectedOnDayFor([], "scheduled", "8", MONDAY)).toBe(3);
    // A PRN medication carrying a stale legacy interval expects nothing.
    expect(expectedOnDayFor(undefined, "as_needed", "8", MONDAY)).toBe(0);
    expect(expectedOnDayFor(undefined, "scheduled", "0", MONDAY)).toBe(0);
  });
});

describe("isDayAttributable", () => {
  const interval = (intervalHours: string) => schedule({ scheduleKind: "interval", intervalHours });
  const fixed = schedule({ scheduleKind: "fixed_time", timeOfDay: "09:00", daysOfWeek: [1] });

  it("is false only for an interval longer than a day", () => {
    expect(isDayAttributable([interval("24")], "scheduled", null)).toBe(true);
    expect(isDayAttributable([interval("8")], "scheduled", null)).toBe(true);
    expect(isDayAttributable([interval("24.5")], "scheduled", null)).toBe(false);
    expect(isDayAttributable([interval("168")], "scheduled", null)).toBe(false);
  });

  it("is true for fixed-time and PRN rows, and false once any row is a long interval", () => {
    expect(isDayAttributable([fixed], "scheduled", null)).toBe(true);
    expect(isDayAttributable([schedule({ scheduleKind: "prn" })], "as_needed", null)).toBe(true);
    expect(isDayAttributable([fixed, interval("48")], "scheduled", null)).toBe(false);
  });

  it("reads the legacy column only without schedule rows, and only when scheduled", () => {
    expect(isDayAttributable(undefined, "scheduled", "48")).toBe(false);
    expect(isDayAttributable(undefined, "scheduled", "12")).toBe(true);
    // Schedule rows win over a stale legacy interval.
    expect(isDayAttributable([fixed], "scheduled", "48")).toBe(true);
    // An as-needed medication expects nothing, so there is nothing to leave out.
    expect(isDayAttributable(undefined, "as_needed", "48")).toBe(true);
  });
});

describe("resolveMedicationFilter", () => {
  const owned = ["med-a", "med-b", "med-c"];

  it("returns undefined when nothing was requested", () => {
    expect(resolveMedicationFilter([], owned)).toBeUndefined();
  });

  it("keeps only ids the user owns, preserving request order", () => {
    expect(resolveMedicationFilter(["med-c", "not-mine", "med-a"], owned)).toEqual([
      "med-c",
      "med-a",
    ]);
  });

  it("collapses duplicate ids", () => {
    expect(resolveMedicationFilter(["med-b", "med-b", "med-b"], owned)).toEqual(["med-b"]);
  });

  it("treats an all-invalid request as no filter", () => {
    expect(resolveMedicationFilter(["x", "y"], owned)).toBeUndefined();
  });

  it("accepts any iterable of owned ids", () => {
    expect(resolveMedicationFilter(["med-a"], new Set(owned))).toEqual(["med-a"]);
  });
});
