import { describe, it, expect, vi } from "vitest";

// detail.ts is pure. unusedDb throws if an import ever reaches the database.
vi.mock("$lib/server/db", async () => (await import("./helpers/fake-db")).unusedDb);

import {
  adherenceByWeekday,
  bucketIndexOf,
  fixedTimeTargetsByMedication,
  medicationDetails,
  planBuckets,
  recentActivity,
  sideEffectTimeline,
  signedOffsetMinutes,
  skipsByWeekday,
  stockHistory,
  summariseRuns,
  timingAgainstSchedule,
  timingBucketOf,
  weekdayAdherenceOmits,
  weekGrid,
  type DayPoint,
  type DoseEvent,
  type InventoryEvent,
  type MedicationFact,
  type MedicationStatRow,
} from "$lib/server/analytics/detail";
import { shiftDayKey } from "$lib/utils/time";
import { seriesDay } from "./helpers/analytics-detail-fixture";

let seq = 0;
function dose(over: Partial<DoseEvent> & { takenAt: Date }): DoseEvent {
  seq += 1;
  return {
    id: `d${seq}`,
    medicationId: "m1",
    quantity: 1,
    status: "taken",
    sideEffects: null,
    ...over,
  };
}

/** A day axis from `start`: one point per count, expecting `expected` a day. */
function axis(start: string, counts: number[], expected = 1): DayPoint[] {
  return counts.map((doseCount, i) => ({
    date: shiftDayKey(start, i),
    doseCount,
    expected,
    adherence: Math.min(100, Math.round((doseCount / Math.max(expected, 1)) * 100)),
  }));
}

describe("summariseRuns", () => {
  it("finds the longest run of dose days and names its dates", () => {
    // 2026-06-01 is day 0. Dose days: 1,2 then 4,5,6 then 9.
    const runs = summariseRuns(axis("2026-06-01", [0, 1, 1, 0, 2, 1, 1, 0, 0, 1]));
    expect(runs.totalDays).toBe(10);
    expect(runs.activeDays).toBe(6);
    expect(runs.longestStreak).toEqual({ days: 3, fromKey: "2026-06-05", toKey: "2026-06-07" });
  });

  it("counts a break only between two dose days", () => {
    // Three leading empty days, a two-day break, four trailing empty days.
    // Only the two-day one sits between doses.
    const runs = summariseRuns(axis("2026-06-01", [0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0]));
    expect(runs.longestBreak).toEqual({ days: 2, fromKey: "2026-06-05", toKey: "2026-06-06" });
  });

  it("reports no break when dose days are consecutive, and nothing for no doses", () => {
    expect(summariseRuns(axis("2026-06-01", [0, 1, 1, 1, 0])).longestBreak).toBeNull();
    expect(summariseRuns(axis("2026-06-01", [0, 0, 0]))).toEqual({
      totalDays: 3,
      activeDays: 0,
      longestStreak: null,
      longestBreak: null,
    });
  });

  it("keeps the earlier of two equal runs", () => {
    const runs = summariseRuns(axis("2026-06-01", [1, 1, 0, 1, 1]));
    expect(runs.longestStreak?.fromKey).toBe("2026-06-01");
  });
});

describe("adherenceByWeekday", () => {
  // After every fixture day unless a test is about today.
  const LATER = "2026-12-31";

  it("groups each weekday's days that expected a dose", () => {
    // 2026-06-01 is a Monday. Two Mondays: 1 of 1, then 0 of 1.
    const series = [1, 1, 1, 1, 1, 1, 1, 0].map((taken, i) =>
      seriesDay(shiftDayKey("2026-06-01", i), 1, taken),
    );
    const byDay = adherenceByWeekday(series, LATER);
    expect(byDay[1]).toEqual({ dayOfWeek: 1, adherence: 50, days: 2 });
    expect(byDay[2]).toEqual({ dayOfWeek: 2, adherence: 100, days: 1 });
  });

  it("divides the weekday's credited doses by its expected ones, not the mean of its days", () => {
    // Two Mondays: 3 of 3, then 0 of 1. Three of four doses is 75%; the mean
    // of 100% and 0% would say 50%.
    const series = [seriesDay("2026-06-01", 3, 3), seriesDay("2026-06-08", 1, 0)];
    expect(adherenceByWeekday(series, LATER)[1]).toEqual({ dayOfWeek: 1, adherence: 75, days: 2 });
  });

  it("leaves a day that expected nothing out, and reads null with none", () => {
    const series = [
      seriesDay("2026-06-01", 1, 1),
      // The series scores a day with nothing expected 0; it must not count.
      seriesDay("2026-06-08", 0, 0),
    ];
    const byDay = adherenceByWeekday(series, LATER);
    expect(byDay[1]).toEqual({ dayOfWeek: 1, adherence: 100, days: 1 });
    expect(byDay[3]).toEqual({ dayOfWeek: 3, adherence: null, days: 0 });
  });

  it("leaves today out: an unfinished day is not a weekday's score", () => {
    // Thursday 2026-06-04 at breakfast: one of today's two doses taken. The
    // Thursday before was 2 of 2. With today counted, Thursday read 75%.
    const series = [seriesDay("2026-05-28", 2, 2), seriesDay("2026-06-04", 2, 1)];
    expect(adherenceByWeekday(series, "2026-06-04")[4]).toEqual({
      dayOfWeek: 4,
      adherence: 100,
      days: 1,
    });
    // The day after, that Thursday is finished and counts.
    expect(adherenceByWeekday(series, "2026-06-05")[4]).toEqual({
      dayOfWeek: 4,
      adherence: 75,
      days: 2,
    });
  });

  it("reads only the day-attributable pair, so a weekly dose blames no weekday", () => {
    // A daily medication taken every day, beside a weekly one that falls
    // due on the seventh day and was missed. Every weekday is 100%: over the
    // whole pair that Sunday would be 1 of 2, for a dose with no weekday.
    const series = Array.from({ length: 7 }, (_, i) =>
      seriesDay(shiftDayKey("2026-06-01", i), i === 6 ? 2 : 1, 1, {
        attributable: { credited: 1, expected: 1 },
        omitsSparse: true,
      }),
    );
    const byDay = adherenceByWeekday(series, LATER);
    expect(byDay.map((d) => d.adherence)).toEqual([100, 100, 100, 100, 100, 100, 100]);
    expect(weekdayAdherenceOmits(series, LATER)).toBe(true);
  });

  it("caps a weekday at 100", () => {
    // Credit never runs past expectation in the series; if it ever did, a
    // weekday must still not read above 100.
    const series = [seriesDay("2026-06-01", 1, 2)];
    expect(adherenceByWeekday(series, LATER)[1].adherence).toBe(100);
  });
});

describe("weekdayAdherenceOmits", () => {
  // A weekly medication running beside a daily one, on a day no weekly dose
  // falls due: the day's two pairs are identical, and it is still left out.
  const omitted = seriesDay("2026-06-01", 1, 1, { omitsSparse: true });

  it("is false when every medication is on the weekday chart", () => {
    expect(weekdayAdherenceOmits([seriesDay("2026-06-01", 2, 1)], "2026-06-02")).toBe(false);
  });

  it("is true when a sparse medication was running on a finished day, due or not", () => {
    expect(weekdayAdherenceOmits([omitted], "2026-06-02")).toBe(true);
  });

  it("ignores today, which the chart leaves out as well", () => {
    expect(weekdayAdherenceOmits([omitted], "2026-06-01")).toBe(false);
  });
});

describe("planBuckets and bucketIndexOf", () => {
  it("draws up to 31 days one by one and anything longer by week", () => {
    expect(planBuckets(axis("2026-06-01", Array(31).fill(0))).size).toBe(1);
    const weekly = planBuckets(axis("2026-06-01", Array(32).fill(0)));
    expect(weekly.size).toBe(7);
    expect(weekly.starts).toEqual([
      "2026-06-01",
      "2026-06-08",
      "2026-06-15",
      "2026-06-22",
      "2026-06-29",
    ]);
  });

  it("places a day in its week and clamps a day outside the axis", () => {
    const plan = planBuckets(axis("2026-06-01", Array(32).fill(0)));
    expect(bucketIndexOf(plan, "2026-06-07")).toBe(0);
    expect(bucketIndexOf(plan, "2026-06-08")).toBe(1);
    expect(bucketIndexOf(plan, "2026-07-20")).toBe(4);
    expect(bucketIndexOf(plan, "2026-05-20")).toBe(0);
    expect(bucketIndexOf({ size: 1, starts: [] }, "2026-06-01")).toBeNull();
  });
});

describe("weekGrid and skipsByWeekday", () => {
  it("files a dose under its weekday and hour in the user's zone", () => {
    // 23:30 UTC on Sunday 7 June is 00:30 on Monday 8 June in London (BST).
    const events = [dose({ takenAt: new Date("2026-06-07T23:30:00Z") })];
    expect(weekGrid(events, "Europe/London")[1][0]).toBe(1);
    expect(weekGrid(events, "UTC")[0][23]).toBe(1);
  });

  it("counts taken doses only in the grid and skipped only in the skips", () => {
    const events = [
      dose({ takenAt: new Date("2026-06-08T08:00:00Z") }),
      dose({ takenAt: new Date("2026-06-08T08:10:00Z"), status: "skipped" }),
    ];
    expect(weekGrid(events, "UTC")[1][8]).toBe(1);
    expect(skipsByWeekday(events, "UTC")).toEqual([0, 1, 0, 0, 0, 0, 0]);
  });

  it("files a skip under its weekday in the user's zone", () => {
    // 03:30 UTC on Tuesday 3 November is 22:30 on Monday 2 November in New
    // York, the day after it fell back to UTC-5.
    const events = [dose({ takenAt: new Date("2026-11-03T03:30:00Z"), status: "skipped" })];
    expect(skipsByWeekday(events, "America/New_York")).toEqual([0, 1, 0, 0, 0, 0, 0]);
    expect(skipsByWeekday(events, "UTC")).toEqual([0, 0, 1, 0, 0, 0, 0]);
  });
});

describe("signedOffsetMinutes", () => {
  const at = (hh: number, mm: number) => hh * 60 + mm;

  it("is negative early and positive late", () => {
    const targets = [{ minutes: at(8, 0), daysOfWeek: null }];
    expect(signedOffsetMinutes(at(7, 40), 1, targets)).toBe(-20);
    expect(signedOffsetMinutes(at(8, 25), 1, targets)).toBe(25);
  });

  it("measures round midnight, not across the whole day", () => {
    expect(signedOffsetMinutes(at(23, 50), 1, [{ minutes: at(0, 5), daysOfWeek: null }])).toBe(-15);
    expect(signedOffsetMinutes(at(0, 10), 1, [{ minutes: at(23, 55), daysOfWeek: null }])).toBe(15);
  });

  it("takes the nearest target that applies on the dose's weekday", () => {
    const targets = [
      { minutes: at(8, 0), daysOfWeek: [1] },
      { minutes: at(20, 0), daysOfWeek: null },
    ];
    // On a Tuesday the 08:00 slot does not exist, so 08:05 is measured against 20:00.
    expect(signedOffsetMinutes(at(8, 5), 1, targets)).toBe(5);
    expect(signedOffsetMinutes(at(8, 5), 2, targets)).toBe(-715);
    expect(signedOffsetMinutes(at(8, 5), 2, [targets[0]])).toBeNull();
  });

  it("reaches a slot on the neighbouring weekday across midnight", () => {
    const mondayOnly = [{ minutes: at(0, 5), daysOfWeek: [1] }];
    // Sunday 23:50 is 15 minutes early for Monday's 00:05.
    expect(signedOffsetMinutes(at(23, 50), 0, mondayOnly)).toBe(-15);
    const sundayOnly = [{ minutes: at(23, 55), daysOfWeek: [0] }];
    // Monday 00:10 is 15 minutes late for Sunday's 23:55.
    expect(signedOffsetMinutes(at(0, 10), 1, sundayOnly)).toBe(15);
  });

  it("does not wrap to a neighbouring day the slot does not run on", () => {
    const mondayOnly = [{ minutes: at(0, 5), daysOfWeek: [1] }];
    // Monday 23:50: Tuesday has no 00:05, and Monday's own was 23h45 ago.
    expect(signedOffsetMinutes(at(23, 50), 1, mondayOnly)).toBeNull();
    // Saturday 23:50 is two days from the slot.
    expect(signedOffsetMinutes(at(23, 50), 6, mondayOnly)).toBeNull();
  });

  it("keeps the same-day sign on an exact twelve-hour tie", () => {
    expect(signedOffsetMinutes(at(20, 0), 3, [{ minutes: at(8, 0), daysOfWeek: null }])).toBe(720);
    expect(signedOffsetMinutes(at(8, 0), 3, [{ minutes: at(20, 0), daysOfWeek: null }])).toBe(-720);
  });
});

describe("timingBucketOf", () => {
  it("puts each boundary in the bucket its label names", () => {
    expect([-61, -60, -16, -15, 0, 15, 16, 60, 61].map(timingBucketOf)).toEqual([
      "early-60",
      "early",
      "early",
      "on-time",
      "on-time",
      "on-time",
      "late",
      "late",
      "late-60",
    ]);
  });
});

describe("timingAgainstSchedule", () => {
  const targets = fixedTimeTargetsByMedication(
    new Map([
      ["m1", [{ scheduleKind: "fixed_time", timeOfDay: "08:00", daysOfWeek: null }]],
      ["m2", [{ scheduleKind: "interval", timeOfDay: null, daysOfWeek: null }]],
    ]),
  );

  it("keeps only medications with a clock time", () => {
    expect([...targets.keys()]).toEqual(["m1"]);
  });

  it("summarises taken doses of fixed-time medications", () => {
    const events = [
      dose({ takenAt: new Date("2026-06-08T08:05:00Z") }), // +5
      dose({ takenAt: new Date("2026-06-09T08:40:00Z") }), // +40
      dose({ takenAt: new Date("2026-06-10T06:30:00Z") }), // -90
      dose({ takenAt: new Date("2026-06-10T08:00:00Z"), status: "skipped" }),
      dose({ takenAt: new Date("2026-06-10T12:00:00Z"), medicationId: "m2" }),
    ];
    const timing = timingAgainstSchedule(events, targets, "UTC")!;
    expect(timing.sampleSize).toBe(3);
    expect(timing.medianOffsetMinutes).toBe(5);
    expect(timing.onTimeCount).toBe(1);
    expect(timing.buckets.map((b) => b.count)).toEqual([1, 0, 1, 1, 0]);
    expect(timing.perMedication).toEqual({ m1: { sampleSize: 3, medianOffsetMinutes: 5 } });
  });

  it("reads the clock in the user's zone", () => {
    // 07:00 UTC is 08:00 in London in June.
    const events = [dose({ takenAt: new Date("2026-06-08T07:00:00Z") })];
    expect(timingAgainstSchedule(events, targets, "Europe/London")!.medianOffsetMinutes).toBe(0);
    expect(timingAgainstSchedule(events, targets, "UTC")!.medianOffsetMinutes).toBe(-60);
  });

  it("counts a dose late on the evening before a one-day slot, in the user's zone", () => {
    const mondayOnly = fixedTimeTargetsByMedication(
      new Map([["m1", [{ scheduleKind: "fixed_time", timeOfDay: "00:05", daysOfWeek: [1] }]]]),
    );
    // 2026-06-07 11:50 UTC is Sunday 23:50 in Auckland (UTC+12 in June), and
    // still Sunday morning in UTC, where the Monday slot is out of reach.
    const events = [dose({ takenAt: new Date("2026-06-07T11:50:00Z") })];
    const timing = timingAgainstSchedule(events, mondayOnly, "Pacific/Auckland")!;
    expect(timing.sampleSize).toBe(1);
    expect(timing.medianOffsetMinutes).toBe(-15);
    expect(timingAgainstSchedule(events, mondayOnly, "UTC")).toBeNull();
  });

  it("is null with no fixed-time medication or no matching dose", () => {
    const events = [dose({ takenAt: new Date("2026-06-08T08:00:00Z"), medicationId: "m2" })];
    expect(timingAgainstSchedule(events, targets, "UTC")).toBeNull();
    expect(timingAgainstSchedule(events, new Map(), "UTC")).toBeNull();
  });
});

describe("medicationDetails", () => {
  const stat = (over: Partial<MedicationStatRow>): MedicationStatRow => ({
    medicationId: "m1",
    medicationName: "Ramipril",
    colour: "#111111",
    takenEvents: 0,
    takenQuantity: 0,
    skippedEvents: 0,
    expectedTotal: 0,
    adherence: 0,
    ...over,
  });
  const plan = planBuckets(axis("2026-06-01", Array(7).fill(0)));

  it("gives a scheduled medication its expectation, missed count and adherence", () => {
    const [detail] = medicationDetails({
      allStats: [
        stat({
          takenEvents: 4,
          takenQuantity: 4,
          skippedEvents: 1,
          expectedTotal: 7,
          adherence: 57.1,
        }),
      ],
      scheduledIds: new Set(["m1"]),
      archivedIds: new Set(),
      events: [],
      plan,
      timing: null,
      timezone: "UTC",
    });
    expect(detail.kind).toBe("scheduled");
    expect(detail.expectedTotal).toBe(7);
    // 7 expected, 4 taken, 1 skipped.
    expect(detail.missedEvents).toBe(2);
    expect(detail.adherence).toBe(57.1);
  });

  it("gives an as-needed medication no expectation, missed count or adherence", () => {
    const [detail] = medicationDetails({
      allStats: [stat({ takenEvents: 3, takenQuantity: 3 })],
      scheduledIds: new Set(),
      archivedIds: new Set(["m1"]),
      events: [],
      plan,
      timing: null,
      timezone: "UTC",
    });
    expect(detail.kind).toBe("as-needed");
    expect(detail.isArchived).toBe(true);
    expect([detail.expectedTotal, detail.missedEvents, detail.adherence]).toEqual([
      null,
      null,
      null,
    ]);
  });

  it("derives days, gaps, side effects and the per-bucket series from taken doses", () => {
    const events = [
      dose({ takenAt: new Date("2026-06-03T09:00:00Z") }),
      dose({ takenAt: new Date("2026-06-01T08:00:00Z") }),
      dose({
        takenAt: new Date("2026-06-01T20:00:00Z"),
        sideEffects: [{ name: "Nausea", severity: "mild" }],
      }),
      dose({ takenAt: new Date("2026-06-02T08:00:00Z"), status: "skipped" }),
      dose({ takenAt: new Date("2026-06-02T08:00:00Z"), medicationId: "other" }),
    ];
    const [detail] = medicationDetails({
      allStats: [stat({ takenEvents: 3, takenQuantity: 3, skippedEvents: 1 })],
      scheduledIds: new Set(),
      archivedIds: new Set(),
      events,
      plan,
      timing: {
        sampleSize: 3,
        medianOffsetMinutes: 0,
        onTimeCount: 3,
        buckets: [],
        perMedication: { m1: { sampleSize: 3, medianOffsetMinutes: 12 } },
      },
      timezone: "UTC",
    });
    expect(detail.activeDays).toBe(2);
    expect(detail.firstTakenAt).toEqual(new Date("2026-06-01T08:00:00Z"));
    expect(detail.lastTakenAt).toEqual(new Date("2026-06-03T09:00:00Z"));
    // Gaps of 12h and 37h between the three taken doses.
    expect(detail.longestIntervalMs).toBe(37 * 3_600_000);
    expect(detail.medianIntervalMs).toBe(24.5 * 3_600_000);
    expect(detail.sideEffectCount).toBe(1);
    expect(detail.spark).toEqual([2, 0, 1, 0, 0, 0, 0]);
    expect(detail.timing).toEqual({ sampleSize: 3, medianOffsetMinutes: 12 });
  });

  it("counts dose days and fills the series by the user's civil day", () => {
    // Auckland is UTC+12 in June. 20:30Z on 1 June and 00:30Z on 2 June are
    // 08:30 and 12:30 on 2 June there: one local day, two UTC ones.
    const events = [
      dose({ takenAt: new Date("2026-06-01T20:30:00Z") }),
      dose({ takenAt: new Date("2026-06-02T00:30:00Z") }),
    ];
    const run = (timezone: string) =>
      medicationDetails({
        allStats: [stat({ takenEvents: 2, takenQuantity: 2 })],
        scheduledIds: new Set(),
        archivedIds: new Set(),
        events,
        plan,
        timing: null,
        timezone,
      })[0];
    expect(run("Pacific/Auckland").activeDays).toBe(1);
    expect(run("Pacific/Auckland").spark).toEqual([0, 2, 0, 0, 0, 0, 0]);
    expect(run("UTC").activeDays).toBe(2);
    expect(run("UTC").spark).toEqual([1, 1, 0, 0, 0, 0, 0]);
  });

  it("omits a medication with nothing logged and nothing expected", () => {
    const details = medicationDetails({
      allStats: [stat({}), stat({ medicationId: "m2", expectedTotal: 5 })],
      scheduledIds: new Set(["m1", "m2"]),
      archivedIds: new Set(),
      events: [],
      plan,
      timing: null,
      timezone: "UTC",
    });
    expect(details.map((d) => d.medicationId)).toEqual(["m2"]);
    expect(details[0].longestIntervalMs).toBeNull();
  });
});

describe("sideEffectTimeline", () => {
  it("counts effects on taken doses, by severity and by bucket", () => {
    const plan = planBuckets(axis("2026-06-01", Array(3).fill(0)));
    const events = [
      dose({
        takenAt: new Date("2026-06-01T08:00:00Z"),
        sideEffects: [
          { name: "Nausea", severity: "mild" },
          { name: "Headache", severity: "severe" },
        ],
      }),
      dose({ takenAt: new Date("2026-06-02T08:00:00Z"), sideEffects: [] }),
      dose({ takenAt: new Date("2026-06-03T08:00:00Z") }),
      dose({
        takenAt: new Date("2026-06-03T09:00:00Z"),
        status: "skipped",
        sideEffects: [{ name: "Nausea", severity: "moderate" }],
      }),
    ];
    expect(sideEffectTimeline(events, plan, "UTC")).toEqual({
      takenDoses: 3,
      dosesWithEffects: 1,
      bySeverity: { mild: 1, moderate: 0, severe: 1 },
      buckets: [
        { start: "2026-06-01", total: 2, severe: 1 },
        { start: "2026-06-02", total: 0, severe: 0 },
        { start: "2026-06-03", total: 0, severe: 0 },
      ],
    });
  });
});

describe("sideEffectTimeline outside UTC", () => {
  it("puts an effect in the bucket of the user's civil day", () => {
    const plan = planBuckets(axis("2026-06-01", Array(3).fill(0)));
    // 20:30Z on 1 June is 08:30 on 2 June in Auckland.
    const events = [
      dose({
        takenAt: new Date("2026-06-01T20:30:00Z"),
        sideEffects: [{ name: "Nausea", severity: "severe" }],
      }),
    ];
    expect(sideEffectTimeline(events, plan, "Pacific/Auckland").buckets).toEqual([
      { start: "2026-06-01", total: 0, severe: 0 },
      { start: "2026-06-02", total: 1, severe: 1 },
      { start: "2026-06-03", total: 0, severe: 0 },
    ]);
    expect(sideEffectTimeline(events, plan, "UTC").buckets[0].total).toBe(1);
  });

  it("files by the week of the user's civil day on a weekly axis", () => {
    // 35 days from Monday 1 June, so the axis is drawn by week. 11:30Z on
    // Sunday 7 June is 23:30 that day in Auckland (the first week); 12:30Z is
    // 00:30 on Monday 8 June (the second), though still 7 June in UTC.
    const plan = planBuckets(axis("2026-06-01", Array(35).fill(0)));
    expect(plan.size).toBe(7);
    const at = (iso: string) =>
      dose({ takenAt: new Date(iso), sideEffects: [{ name: "Nausea", severity: "mild" }] });
    const totals = (timezone: string) =>
      sideEffectTimeline(
        [at("2026-06-07T11:30:00Z"), at("2026-06-07T12:30:00Z")],
        plan,
        timezone,
      ).buckets.map((b) => b.total);
    expect(totals("Pacific/Auckland")).toEqual([1, 1, 0, 0, 0]);
    expect(totals("UTC")).toEqual([2, 0, 0, 0, 0]);
  });
});

const fact = (over: Partial<MedicationFact> = {}): MedicationFact => ({
  id: "m1",
  name: "Ramipril",
  colour: "#111111",
  isArchived: false,
  startedAt: new Date("2025-01-01T00:00:00Z"),
  endedAt: null,
  archivedAt: null,
  inventoryCount: 20,
  ...over,
});

let ledgerSeq = 0;
function ledger(over: Partial<InventoryEvent> & { createdAt: Date }): InventoryEvent {
  ledgerSeq += 1;
  return {
    id: `e${ledgerSeq}`,
    medicationId: "m1",
    eventType: "dose_taken",
    quantityChange: -1,
    previousCount: null,
    newCount: null,
    ...over,
  };
}

describe("stockHistory", () => {
  const WINDOW_START = new Date("2026-06-01T00:00:00Z");

  it("totals refills, adjustments and net dose movement, and traces the level", () => {
    const events = [
      ledger({ createdAt: new Date("2026-06-01T08:00:00Z"), previousCount: 5, newCount: 4 }),
      ledger({
        createdAt: new Date("2026-06-02T08:00:00Z"),
        eventType: "refill",
        quantityChange: 30,
        previousCount: 4,
        newCount: 34,
      }),
      ledger({
        createdAt: new Date("2026-06-03T08:00:00Z"),
        eventType: "dose_deleted",
        quantityChange: 1,
        previousCount: 34,
        newCount: 35,
      }),
      ledger({
        createdAt: new Date("2026-06-04T08:00:00Z"),
        eventType: "manual_adjustment",
        quantityChange: -5,
        previousCount: 35,
        newCount: 30,
      }),
    ];
    expect(stockHistory(events, [fact({ inventoryCount: 30 })], WINDOW_START)).toEqual([
      {
        medicationId: "m1",
        medicationName: "Ramipril",
        colour: "#111111",
        currentCount: 30,
        refills: 1,
        refillUnits: 30,
        lastRefillAt: new Date("2026-06-02T08:00:00Z"),
        adjustments: 1,
        // One dose taken, one deleted again: nothing net.
        dosesDeducted: 0,
        levels: [5, 4, 34, 35, 30],
      },
    ]);
  });

  it("lists a tracked medication with no ledger rows and skips an untracked one", () => {
    const entries = stockHistory(
      [],
      [fact(), fact({ id: "m2", name: "Paracetamol", inventoryCount: null })],
      WINDOW_START,
    );
    expect(entries.map((e) => e.medicationId)).toEqual(["m1"]);
    expect(entries[0].levels).toEqual([]);
  });

  it("reports a net return as negative when a dose from before the window is removed in it", () => {
    const events = [
      ledger({
        createdAt: new Date("2026-06-03T08:00:00Z"),
        eventType: "dose_deleted",
        quantityChange: 1,
        previousCount: 20,
        newCount: 21,
      }),
    ];
    expect(
      stockHistory(events, [fact({ inventoryCount: 21 })], WINDOW_START)[0].dosesDeducted,
    ).toBe(-1);
  });

  it("leaves out a medication that stopped before the window and has no ledger row in it", () => {
    const before = new Date(WINDOW_START.getTime() - 1);
    const facts = [
      fact({ id: "archived", isArchived: true, archivedAt: before }),
      // `endedAt` arrives by import or the API and closes the lifecycle too.
      fact({ id: "ended", endedAt: before }),
      // Whichever comes first: ended long ago, archived only yesterday.
      fact({ id: "both", endedAt: before, archivedAt: new Date("2026-06-05T00:00:00Z") }),
      fact({ id: "stopped-at-start", archivedAt: WINDOW_START }),
      fact({ id: "stopped-inside", archivedAt: new Date("2026-06-05T00:00:00Z") }),
      fact({ id: "running" }),
    ];
    expect(stockHistory([], facts, WINDOW_START).map((e) => e.medicationId)).toEqual([
      "stopped-at-start",
      "stopped-inside",
      "running",
    ]);
  });

  it("keeps a long-stopped medication that has a ledger row in the window", () => {
    const facts = [fact({ isArchived: true, archivedAt: new Date("2025-06-01T00:00:00Z") })];
    const events = [
      ledger({
        createdAt: new Date("2026-06-03T08:00:00Z"),
        eventType: "manual_adjustment",
        quantityChange: -20,
        previousCount: 20,
        newCount: 0,
      }),
    ];
    expect(stockHistory(events, facts, WINDOW_START).map((e) => e.medicationId)).toEqual(["m1"]);
  });
});

describe("recentActivity", () => {
  const window = { from: new Date("2026-06-01T00:00:00Z"), to: null };

  it("merges doses, stock changes and lifecycle, newest first", () => {
    const items = recentActivity({
      events: [
        dose({ id: "a", takenAt: new Date("2026-06-02T08:00:00Z"), quantity: 2 }),
        dose({ id: "b", takenAt: new Date("2026-06-03T08:00:00Z"), status: "skipped" }),
      ],
      inventoryEvents: [
        // Mirrors dose "a": the dose is already listed.
        ledger({ id: "x", createdAt: new Date("2026-06-02T08:00:00Z") }),
        ledger({
          id: "y",
          createdAt: new Date("2026-06-04T08:00:00Z"),
          eventType: "refill",
          quantityChange: 30,
        }),
      ],
      facts: [
        fact({
          startedAt: new Date("2026-06-01T12:00:00Z"),
          archivedAt: new Date("2026-06-05T12:00:00Z"),
        }),
      ],
      window,
    });
    expect(items.map((i) => [i.id, i.kind, i.quantity])).toEqual([
      ["archived:m1", "archived", null],
      ["stock:y", "refill", 30],
      ["dose:b", "skipped", null],
      ["dose:a", "taken", 2],
      ["started:m1", "started", null],
    ]);
  });

  it("leaves out a lifecycle event outside the window and keeps only the newest", () => {
    const events = Array.from({ length: 20 }, (_, i) =>
      dose({ id: `n${i}`, takenAt: new Date(Date.UTC(2026, 5, 2, i)) }),
    );
    const items = recentActivity({
      events,
      inventoryEvents: [],
      facts: [fact()],
      window,
      limit: 3,
    });
    expect(items.map((i) => i.id)).toEqual(["dose:n19", "dose:n18", "dose:n17"]);
    // Started in 2025, before the window.
    expect(recentActivity({ events: [], inventoryEvents: [], facts: [fact()], window })).toEqual(
      [],
    );
  });

  it("treats the window's end as exclusive, like the queries that fetched the rows", () => {
    // A medication archived on the exact instant a custom range ends belongs
    // to the day after it. One archived a millisecond earlier is inside.
    const to = new Date("2026-06-11T00:00:00Z");
    const bounded = { from: new Date("2026-06-01T00:00:00Z"), to };
    const ids = (archivedAt: Date) =>
      recentActivity({
        events: [],
        inventoryEvents: [],
        facts: [fact({ archivedAt })],
        window: bounded,
      }).map((i) => i.id);

    expect(ids(to)).toEqual([]);
    expect(ids(new Date(to.getTime() - 1))).toEqual(["archived:m1"]);
  });

  it("drops a row whose medication is filtered out", () => {
    const events = [dose({ takenAt: new Date("2026-06-02T08:00:00Z"), medicationId: "gone" })];
    expect(recentActivity({ events, inventoryEvents: [], facts: [fact()], window })).toEqual([]);
  });
});
