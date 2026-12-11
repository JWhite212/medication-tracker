// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

vi.mock("$lib/server/db", async () => (await import("../helpers/pg-db")).dbMock);

import { pgDb } from "../helpers/pg-db";

const {
  analyticsWindow,
  getDailyAdherenceSeries,
  getDailyDoseCounts,
  getDoseStatusBreakdown,
  getPerMedicationStats,
} = await import("../../../src/lib/server/analytics");
const { getDoseEvents } = await import("../../../src/lib/server/analytics/events");
const { adherenceByWeekday, weekdayAdherenceOmits } =
  await import("../../../src/lib/server/analytics/detail");
const { bucketTrend } = await import("../../../src/lib/utils/trend-chart");
const { shiftDayKey } = await import("../../../src/lib/utils/time");

/**
 * Three things the analytics numbers got wrong about WHICH DAYS they cover,
 * all on an account east of UTC so a boundary taken in UTC lands on the wrong
 * civil day:
 *
 * - **Days that have not finished.** A range ending today charged this
 *   evening's doses as Missed at breakfast, and one ending tomorrow charged
 *   tomorrow's as well.
 * - **Which day a dose is expected on.** The daily series spread a
 *   Monday-only dose as a seventh of a dose every day, and capped a weekly
 *   medication's dose at the seventh it "expected" that day.
 * - **Where a preset's denominator starts.** It began at `now - days * 24h`
 *   while the doses were counted from that day's local midnight.
 *
 * On PGlite because every figure here is a query result: the window
 * predicates, the LEFT JOIN and the `AT TIME ZONE` day grouping are decided
 * by the database.
 */

// Pacific/Auckland is UTC+12 in August (NZST, no DST until late September).
const TZ = "Pacific/Auckland";
/** A wall clock on the account's own calendar, as an instant. */
const nz = (day: string, time: string) => new Date(`${day}T${time}:00+12:00`);

// Friday 21 August 2026, 09:00 in Auckland. In UTC it is still the 20th.
const TODAY = "2026-08-21";
const NOW = nz(TODAY, "09:00");
const LONG_AGO = new Date("2026-01-01T00:00:00Z");

beforeAll(() => {
  // Date only: faking all timers stalls PGlite's WASM layer.
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterAll(() => {
  vi.useRealTimers();
});

beforeEach(async () => {
  vi.setSystemTime(NOW);
  await pgDb.reset();
  await pgDb.seedUser();
});

async function seedMed(id: string, over: Parameters<typeof pgDb.seedMedication>[0] = {}) {
  await pgDb.seedMedication({
    id,
    name: `Med ${id}`,
    scheduleType: "scheduled",
    startedAt: LONG_AGO,
    ...over,
  });
}

async function seedThriceDaily(id: string) {
  await seedMed(id);
  for (const timeOfDay of ["08:00", "14:00", "20:00"]) {
    await pgDb.seedSchedule({ medicationId: id, scheduleKind: "fixed_time", timeOfDay });
  }
}

/** The civil range `fromDay`..`toDay`, both included, as the page builds it. */
const range = (fromDay: string, toDayExclusive: string) => ({
  from: nz(fromDay, "00:00"),
  to: nz(toDayExclusive, "00:00"),
});

describe("a day that has not finished is not charged", () => {
  it("a range of just today expects nothing at breakfast, and misses nothing", async () => {
    // /analytics?from=<today>&to=<today> at 09:00, three doses a day, the
    // 08:00 one taken. It read "Missed 2, 33%".
    await seedThriceDaily("m1");
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz(TODAY, "08:05") });
    const today = range(TODAY, "2026-08-22");

    const [stat] = await getPerMedicationStats("u1", 7, TZ, today);
    const breakdown = await getDoseStatusBreakdown("u1", 7, TZ, today);

    expect(stat.takenEvents).toBe(1);
    expect(stat.expectedTotal).toBe(0);
    expect(breakdown.missedEvents).toBe(0);
  });

  it("a range ending tomorrow charges neither today nor tomorrow", async () => {
    // 18, 19 and 20 August are finished: nine doses. Today and tomorrow add
    // none, where they used to add six.
    await seedThriceDaily("m1");

    const [stat] = await getPerMedicationStats("u1", 7, TZ, range("2026-08-18", "2026-08-23"));

    expect(stat.expectedTotal).toBe(9);
  });

  it("leaves a range that ended before today exactly as it was", async () => {
    // The clinician PDF's call shape for a past month: thirty whole days.
    await seedThriceDaily("m1");

    const breakdown = await getDoseStatusBreakdown("u1", 0, TZ, range("2026-07-01", "2026-07-31"));

    expect(breakdown.expectedTotal).toBe(90);
  });

  it("does not start charging today late in the evening", async () => {
    // 22:30: within two hours of midnight, which `clampEffectiveDays` counts
    // as the whole day. Stopping the window at `now` would make this 24.
    vi.setSystemTime(nz(TODAY, "22:30"));
    await seedThriceDaily("m1");

    const [stat] = await getPerMedicationStats("u1", 7, TZ);

    expect(stat.expectedTotal).toBe(21);
  });

  it("stops the daily series at today for a range that names tomorrow", async () => {
    await seedThriceDaily("m1");

    const series = await getDailyAdherenceSeries("u1", 7, TZ, range("2026-08-19", "2026-08-23"));

    expect(series.map((p) => p.date)).toEqual(["2026-08-19", "2026-08-20", "2026-08-21"]);
  });
});

describe("a preset's denominator starts where its doses do", () => {
  it("counts the window's first day from its local midnight", async () => {
    // 15:00 on the 21st, and a medication stopped at noon on the 15th. The
    // 7-day window's doses are counted from local midnight on the 14th.
    vi.setSystemTime(nz(TODAY, "15:00"));
    const stopped = nz("2026-08-15", "12:00");
    await seedMed("m1", { isArchived: true, archivedAt: stopped });
    await pgDb.seedSchedule({ medicationId: "m1", scheduleKind: "fixed_time", timeOfDay: "08:00" });
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz("2026-08-14", "08:00") });

    const [stat] = await getPerMedicationStats("u1", 7, TZ);

    // Midnight on the 14th to noon on the 15th is 36 hours: one whole day.
    // Measured from 15:00 on the 14th it was 21 hours, so nothing was
    // expected while the dose at 08:00 that day was still counted.
    expect(stat.takenEvents).toBe(1);
    expect(stat.expectedTotal).toBe(1);
    expect(stat.adherence).toBe(100);
  });
});

describe("a filter naming only `from`", () => {
  it("is a window from that instant on, not the preset recomputed", async () => {
    // The page hands every query the preset start it resolved once. Here the
    // clock has since moved on a day, as it does for a load that straddles
    // midnight: the 7-day preset worked out now would start on the 15th and
    // lose the dose on the 14th.
    const resolvedStart = nz("2026-08-14", "00:00");
    vi.setSystemTime(nz("2026-08-22", "00:00"));
    await seedMed("m1");
    await pgDb.seedSchedule({ medicationId: "m1", scheduleKind: "fixed_time", timeOfDay: "08:00" });
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz("2026-08-14", "08:00") });
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz("2026-08-21", "23:30") });
    const filter = { from: resolvedStart };

    expect(analyticsWindow(7, TZ, filter)).toEqual({ from: resolvedStart, to: null });
    const counts = await getDailyDoseCounts("u1", 7, TZ, filter);
    expect(counts.map((c) => c.date).sort()).toEqual(["2026-08-14", "2026-08-21"]);
    expect(await getDoseEvents("u1", 7, TZ, filter)).toHaveLength(2);
    // The denominator opens on the same instant: the 14th to the 21st, eight
    // whole days before the 22nd.
    const [stat] = await getPerMedicationStats("u1", 7, TZ, filter);
    expect(stat.takenEvents).toBe(2);
    expect(stat.expectedTotal).toBe(8);
  });

  it("still ignores a filter naming only `to`", () => {
    const window = analyticsWindow(7, TZ, { to: nz("2026-08-10", "00:00") });
    expect(window).toEqual({ from: nz("2026-08-14", "00:00"), to: null });
  });
});

describe("the daily series expects each dose on its own day", () => {
  // Monday 3 August to Sunday 16 August 2026: two finished weeks.
  const FORTNIGHT = range("2026-08-03", "2026-08-17");
  const point = async (date: string, filter = FORTNIGHT) => {
    const series = await getDailyAdherenceSeries("u1", 14, TZ, filter);
    const found = series.find((p) => p.date === date);
    expect(found).toBeDefined();
    return found!;
  };

  it("expects a Monday-only dose on Mondays and on no other day", async () => {
    await seedMed("m1");
    await pgDb.seedSchedule({
      medicationId: "m1",
      scheduleKind: "fixed_time",
      timeOfDay: "08:00",
      daysOfWeek: [1],
    });
    // Taken on the first Monday, at 08:00 in Auckland: still Sunday in UTC.
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz("2026-08-03", "08:00") });

    const series = await getDailyAdherenceSeries("u1", 14, TZ, FORTNIGHT);

    expect(series.filter((p) => p.expectedExact > 0).map((p) => p.date)).toEqual([
      "2026-08-03",
      "2026-08-10",
    ]);
    expect(series[0]).toMatchObject({ expected: 1, expectedExact: 1, credited: 1, adherence: 100 });
    // Tuesday expects nothing. It used to expect a seventh of a dose.
    expect(series[1]).toMatchObject({ expected: 0, expectedExact: 0, adherence: 0 });
    // The Monday it was not taken is a miss, and the only one.
    expect(series[7]).toMatchObject({ expectedExact: 1, credited: 0, adherence: 0 });
    // A fixed-time dose belongs to its day.
    expect(series[0].attributable).toEqual({ credited: 1, expected: 1 });
  });

  it("credits a weekly medication's dose whole, so its week sums to one of one", async () => {
    await seedMed("m1");
    await pgDb.seedSchedule({
      medicationId: "m1",
      scheduleKind: "interval",
      timeOfDay: null,
      intervalHours: "168",
    });
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz("2026-08-05", "08:00") });

    const series = await getDailyAdherenceSeries("u1", 14, TZ, FORTNIGHT);
    const week = series.slice(0, 7);

    // Scored on the day its seven sevenths add up, not the day it was taken.
    expect(week.find((p) => p.date === "2026-08-05")).toMatchObject({ credited: 0 });
    expect(week.find((p) => p.date === "2026-08-09")).toMatchObject({
      credited: 1,
      expectedExact: 1,
      adherence: 100,
    });
    expect(week.reduce((sum, p) => sum + p.credited, 0)).toBe(1);
    expect(week.reduce((sum, p) => sum + p.expectedExact, 0)).toBeCloseTo(1, 10);
    // It has no day of its own, so the weekday chart is handed none of it.
    for (const p of series) expect(p.attributable).toEqual({ credited: 0, expected: 0 });
  });

  it("keeps the cap at the day's expectation once that reaches a whole dose", async () => {
    // Once a day, taken twice: one credited, as before.
    await seedMed("m1");
    await pgDb.seedSchedule({ medicationId: "m1", scheduleKind: "fixed_time", timeOfDay: "08:00" });
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz("2026-08-05", "08:00") });
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz("2026-08-05", "09:00") });

    expect(await point("2026-08-05")).toMatchObject({ doseCount: 2, credited: 1, adherence: 100 });
  });

  it("gives the weekday pair the daily medication and leaves the weekly one out", async () => {
    await seedMed("daily");
    await pgDb.seedSchedule({
      medicationId: "daily",
      scheduleKind: "fixed_time",
      timeOfDay: "08:00",
    });
    // No schedule rows: the legacy column, every 48 hours.
    await seedMed("legacy", { scheduleIntervalHours: "48" });
    await pgDb.seedDose({ medicationId: "daily", takenAt: nz("2026-08-05", "08:00") });
    await pgDb.seedDose({ medicationId: "legacy", takenAt: nz("2026-08-05", "08:00") });

    // The 48h medication's doses fall due on the 4th, the 6th, ... : the 5th
    // carries the daily tablet alone, and the 6th carries both, met by the
    // dose taken on the 5th.
    expect(await point("2026-08-05")).toMatchObject({
      expectedExact: 1,
      credited: 1,
      attributable: { credited: 1, expected: 1 },
    });
    expect(await point("2026-08-06")).toMatchObject({
      expectedExact: 2,
      credited: 1,
      attributable: { credited: 0, expected: 1 },
    });
  });

  it("does not move the headline denominator", async () => {
    // Monday-only over two weeks: two Mondays, two expected.
    await seedMed("m1");
    await pgDb.seedSchedule({
      medicationId: "m1",
      scheduleKind: "fixed_time",
      timeOfDay: "08:00",
      daysOfWeek: [1],
    });

    const [stat] = await getPerMedicationStats("u1", 14, TZ, FORTNIGHT);

    expect(stat.expectedTotal).toBe(2);
  });
});

describe("a custom range that reaches today or past it, figure by figure", () => {
  // Three doses a day, every one of them taken on the 18th and 19th and one
  // on the 20th. At 09:00 on the 21st the finished days expected nine.
  async function seedWeek() {
    await seedThriceDaily("m1");
    for (const day of ["2026-08-18", "2026-08-19"]) {
      for (const time of ["08:00", "14:00", "20:00"]) {
        await pgDb.seedDose({ medicationId: "m1", takenAt: nz(day, time) });
      }
    }
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz("2026-08-20", "08:00") });
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz(TODAY, "08:00") });
  }

  for (const [name, toExclusive] of [
    ["ending today", "2026-08-22"],
    ["ending tomorrow", "2026-08-23"],
  ] as const) {
    it(`${name}: the stats, the breakdown and the series agree on the finished days`, async () => {
      await seedWeek();
      const filter = range("2026-08-18", toExclusive);

      const [stat] = await getPerMedicationStats("u1", 7, TZ, filter);
      const breakdown = await getDoseStatusBreakdown("u1", 7, TZ, filter);
      const series = await getDailyAdherenceSeries("u1", 7, TZ, filter);

      // Today's 08:00 dose is a dose taken; nothing is expected of today yet.
      expect(stat.takenEvents).toBe(8);
      expect(breakdown.takenEvents).toBe(8);
      expect(stat.expectedTotal).toBe(9);
      expect(breakdown.expectedTotal).toBe(9);
      // ...and it is not SCORED yet either. Seven of the finished days' nine
      // were taken and two were missed. Counted in the numerator, today's
      // dose settled one of the 20th's two real misses ("Missed 1, 88.9%");
      // with today charged in full, its two remaining doses read as misses
      // too ("Missed 4").
      expect(stat.scoredTakenEvents).toBe(7);
      expect(stat.adherence).toBe(77.8);
      expect(breakdown.missedEvents).toBe(2);
      expect(breakdown.adherencePercent).toBe(77.8);
      // The series draws today (its doses are real) and never tomorrow.
      expect(series.map((p) => p.date)).toEqual([
        "2026-08-18",
        "2026-08-19",
        "2026-08-20",
        "2026-08-21",
      ]);
      expect(series[3].doseCount).toBe(1);
    });
  }
});

describe("today's doses are counted, and scored tomorrow", () => {
  async function seedDaily(id = "m1") {
    await seedMed(id);
    await pgDb.seedSchedule({ medicationId: id, scheduleKind: "fixed_time", timeOfDay: "08:00" });
  }

  it("a preset: this morning's dose does not pay for a day that was missed", async () => {
    // Seven finished days, 14 to 20 August. The 17th was missed; today's
    // dose is taken. Six of seven, not seven of seven.
    await seedDaily();
    for (const day of ["14", "15", "16", "18", "19", "20", "21"]) {
      await pgDb.seedDose({ medicationId: "m1", takenAt: nz(`2026-08-${day}`, "08:00") });
    }

    const [stat] = await getPerMedicationStats("u1", 7, TZ);
    const breakdown = await getDoseStatusBreakdown("u1", 7, TZ);

    expect(stat.takenEvents).toBe(7);
    expect(stat.expectedTotal).toBe(7);
    expect(stat.adherence).toBe(85.7);
    expect(stat.overuse).toBe(0);
    expect(breakdown.missedEvents).toBe(1);
    expect(breakdown.adherencePercent).toBe(85.7);
  });

  it("a skip logged today does not resolve a finished day's miss", async () => {
    await seedDaily();
    for (const day of ["14", "15", "16", "18", "19", "20"]) {
      await pgDb.seedDose({ medicationId: "m1", takenAt: nz(`2026-08-${day}`, "08:00") });
    }
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz(TODAY, "08:00"), status: "skipped" });

    const breakdown = await getDoseStatusBreakdown("u1", 7, TZ);

    expect(breakdown.skippedEvents).toBe(1);
    expect(breakdown.missedEvents).toBe(1);
  });

  it("yesterday and today both taken is not overuse on a report ending today", async () => {
    // The clinician PDF's call for from=<yesterday>&to=<today>. One day is
    // charged; with today's dose scored it printed "Overuse: 100%".
    await seedDaily();
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz("2026-08-20", "08:00") });
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz(TODAY, "08:00") });

    const report = range("2026-08-20", "2026-08-22");
    const breakdown = await getDoseStatusBreakdown("u1", 0, TZ, report);
    const [stat] = await getPerMedicationStats("u1", 0, TZ, report);

    expect(stat.overuse).toBe(0);
    expect(breakdown.takenEvents).toBe(2);
    expect(breakdown.expectedTotal).toBe(1);
    expect(breakdown.adherencePercent).toBe(100);
    expect(breakdown.overusePercent).toBe(0);
  });

  it("scores every dose of a range that ended before today", async () => {
    await seedDaily();
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz("2026-08-10", "08:00") });
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz("2026-08-11", "23:59") });

    const [stat] = await getPerMedicationStats("u1", 0, TZ, range("2026-08-10", "2026-08-12"));

    expect(stat.scoredTakenEvents).toBe(2);
    expect(stat.adherence).toBe(100);
  });
});

describe("one clock for the whole request", () => {
  // The load resolves `now` once and hands it over as `asOf`. Here the
  // database's clock has already ticked into the 22nd; the request began at
  // 23:59 on the 21st and every figure must still stop at the 21st.
  const REQUEST = nz(TODAY, "23:59");

  it("the stats stop at the request's today, not the query's", async () => {
    vi.setSystemTime(nz("2026-08-22", "00:01"));
    await seedThriceDaily("m1");
    const filter = { from: nz("2026-08-14", "00:00"), asOf: REQUEST };

    const [stat] = await getPerMedicationStats("u1", 7, TZ, filter);
    const breakdown = await getDoseStatusBreakdown("u1", 7, TZ, filter);

    // 14 to 20 August. Read from the query's own clock it is 24.
    expect(stat.expectedTotal).toBe(21);
    expect(breakdown.expectedTotal).toBe(21);
  });

  it("the series stops at the request's today too", async () => {
    vi.setSystemTime(nz("2026-08-22", "00:01"));
    await seedThriceDaily("m1");

    const series = await getDailyAdherenceSeries("u1", 7, TZ, {
      from: nz("2026-08-19", "00:00"),
      asOf: REQUEST,
    });

    expect(series.map((p) => p.date)).toEqual(["2026-08-19", "2026-08-20", "2026-08-21"]);
  });
});

describe("a range that has not started", () => {
  it("names no day, where it used to draw tomorrow expecting a full day", async () => {
    await seedThriceDaily("m1");

    const tomorrow = range("2026-08-22", "2026-08-23");

    expect(await getDailyAdherenceSeries("u1", 7, TZ, tomorrow)).toEqual([]);
    const [stat] = await getPerMedicationStats("u1", 7, TZ, tomorrow);
    expect(stat.expectedTotal).toBe(0);
  });
});

describe("today on the daily series", () => {
  it("is drawn for its doses and scored for nothing", async () => {
    // Three a day, the 08:00 one taken. Scored against the whole day this
    // plotted 33% and dragged its week down; every dose logged moved it.
    await seedThriceDaily("m1");
    for (const time of ["08:00", "14:00", "20:00"]) {
      await pgDb.seedDose({ medicationId: "m1", takenAt: nz("2026-08-20", time) });
    }
    await pgDb.seedDose({ medicationId: "m1", takenAt: nz(TODAY, "08:00") });

    const series = await getDailyAdherenceSeries("u1", 7, TZ, range("2026-08-20", "2026-08-22"));

    expect(series.map((p) => p.finished)).toEqual([true, false]);
    expect(series[1]).toMatchObject({
      date: TODAY,
      doseCount: 1,
      expected: 0,
      expectedExact: 0,
      credited: 0,
      adherence: 0,
      attributable: { credited: 0, expected: 0 },
    });
    // A gap on the daily trend, and nothing added to its week.
    expect(bucketTrend(series).points.map((p) => p.value)).toEqual([100, null]);
    expect(bucketTrend(series, 1).points.map((p) => p.value)).toEqual([100]);
  });

  it("follows the request's clock, not the query's", async () => {
    vi.setSystemTime(nz("2026-08-22", "00:01"));
    await seedThriceDaily("m1");

    const series = await getDailyAdherenceSeries("u1", 7, TZ, {
      from: nz("2026-08-20", "00:00"),
      asOf: nz(TODAY, "23:59"),
    });

    expect(series.map((p) => [p.date, p.finished])).toEqual([
      ["2026-08-20", true],
      [TODAY, false],
    ]);
  });
});

describe("a sparse medication's dose does not pay for another's miss", () => {
  it("does not let the injection cover the tablet on the day it falls due", async () => {
    // A daily tablet beside a weekly injection, over the week the injection
    // falls due on the 11th. The injection was taken (on the 5th) and the
    // tablet missed on the 11th: one of two that day. Credited whole against
    // a seventh expected, the injection used to cover the tablet.
    await seedMed("tablet");
    await pgDb.seedSchedule({
      medicationId: "tablet",
      scheduleKind: "fixed_time",
      timeOfDay: "08:00",
    });
    await seedMed("weekly", { scheduleIntervalHours: "168" });
    await pgDb.seedDose({ medicationId: "weekly", takenAt: nz("2026-08-05", "08:00") });
    for (let i = 0; i < 6; i++) {
      await pgDb.seedDose({
        medicationId: "tablet",
        takenAt: nz(shiftDayKey("2026-08-05", i), "08:00"),
      });
    }

    const series = await getDailyAdherenceSeries("u1", 14, TZ, range("2026-08-05", "2026-08-12"));

    expect(series.map((p) => p.adherence)).toEqual([100, 100, 100, 100, 100, 100, 50]);
    expect(series[6]).toMatchObject({
      expectedExact: 2,
      credited: 1,
      attributable: { credited: 0, expected: 1 },
    });
    // The day the injection was taken carries the tablet alone.
    expect(series[0]).toMatchObject({ credited: 1, expectedExact: 1 });
  });

  it("scores a day on the sparse medication when it is the only one", async () => {
    await seedMed("weekly", { scheduleIntervalHours: "168" });
    await pgDb.seedDose({ medicationId: "weekly", takenAt: nz("2026-08-05", "08:00") });

    const series = await getDailyAdherenceSeries("u1", 14, TZ, range("2026-08-05", "2026-08-12"));

    // Nothing is expected until a whole dose has accrued: six days that are
    // gaps on the chart, never 0%, then the week's one dose of one.
    expect(series.map((p) => p.expectedExact)).toEqual([0, 0, 0, 0, 0, 0, 1]);
    expect(series[6]).toMatchObject({ credited: 1, adherence: 100 });
    expect(bucketTrend(series).points.map((p) => p.value)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      100,
    ]);
  });
});

describe("sparse schedules, from the real series to the charts that read it", () => {
  // The pieces are each tested on hand-built days (analytics-detail.test.ts,
  // trend-chart.test.ts). This runs the query's own output through them, so a
  // field the query stops filling, or fills on the wrong day, shows up as a
  // wrong bar. Fourteen whole weeks, Monday 11 May to Sunday 16 August 2026:
  // 98 days, past the 92 at which the trend pools by week.
  const FIRST_MONDAY = "2026-05-11";
  const WEEKS = 14;
  const SPAN = range(FIRST_MONDAY, "2026-08-17");
  const monday = (week: number) => shiftDayKey(FIRST_MONDAY, week * 7);

  async function seedMondayOnly(missedWeek: number) {
    await seedMed("mon");
    await pgDb.seedSchedule({
      medicationId: "mon",
      scheduleKind: "fixed_time",
      timeOfDay: "08:00",
      daysOfWeek: [1],
    });
    for (let week = 0; week < WEEKS; week++) {
      if (week === missedWeek) continue;
      // 08:00 on Monday in Auckland is 20:00 on Sunday in UTC.
      await pgDb.seedDose({ medicationId: "mon", takenAt: nz(monday(week), "08:00") });
    }
  }

  async function seedWeekly(missedWeeks: number[]) {
    await seedMed("wk");
    await pgDb.seedSchedule({
      medicationId: "wk",
      scheduleKind: "interval",
      timeOfDay: null,
      intervalHours: "168",
    });
    for (let week = 0; week < WEEKS; week++) {
      if (missedWeeks.includes(week)) continue;
      // Wednesdays.
      await pgDb.seedDose({
        medicationId: "wk",
        takenAt: nz(shiftDayKey(monday(week), 2), "09:00"),
      });
    }
  }

  const charts = async (medicationIds?: string[]) => {
    const series = await getDailyAdherenceSeries("u1", 90, TZ, { ...SPAN, medicationIds });
    expect(series).toHaveLength(98);
    return {
      weekdays: adherenceByWeekday(series, TODAY),
      omits: weekdayAdherenceOmits(series, TODAY),
      trend: bucketTrend(series),
    };
  };

  it("a Monday-only medication scores Monday alone, and each week on its one dose", async () => {
    await seedMondayOnly(4);

    const { weekdays, omits, trend } = await charts();

    // Thirteen of fourteen Mondays. No other weekday expected anything: it
    // used to read 0% on six of them, a seventh of a dose "missed" each day.
    expect(weekdays).toEqual([
      { dayOfWeek: 0, adherence: null, days: 0 },
      { dayOfWeek: 1, adherence: 93, days: 14 },
      { dayOfWeek: 2, adherence: null, days: 0 },
      { dayOfWeek: 3, adherence: null, days: 0 },
      { dayOfWeek: 4, adherence: null, days: 0 },
      { dayOfWeek: 5, adherence: null, days: 0 },
      { dayOfWeek: 6, adherence: null, days: 0 },
    ]);
    expect(omits).toBe(false);
    expect(trend.size).toBe(7);
    expect(trend.points.map((p) => p.value)).toEqual(
      Array.from({ length: WEEKS }, (_, week) => (week === 4 ? 0 : 100)),
    );
    expect(trend.points[4]).toMatchObject({ from: "2026-06-08", to: "2026-06-14" });
  });

  it("a weekly medication is on no weekday, says so, and scores each week whole", async () => {
    await seedWeekly([2, 9]);

    const { weekdays, omits, trend } = await charts();

    expect(weekdays.map((d) => d.adherence)).toEqual([null, null, null, null, null, null, null]);
    expect(weekdays.map((d) => d.days)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    // The card's note that a medication was left out.
    expect(omits).toBe(true);
    // A week with its dose is 100, not the 14% a capped seventh summed to.
    expect(trend.points.map((p) => p.value)).toEqual(
      Array.from({ length: WEEKS }, (_, week) => (week === 2 || week === 9 ? 0 : 100)),
    );
  });

  it("together: Monday keeps its own score and a week weighs both doses", async () => {
    await seedMondayOnly(4);
    await seedWeekly([2, 4]);

    const { weekdays, omits, trend } = await charts();

    // The weekly medication's Wednesday doses do not appear as a Wednesday
    // score, and do not dilute Monday's.
    expect(weekdays[1]).toEqual({ dayOfWeek: 1, adherence: 93, days: 14 });
    expect(weekdays[3]).toEqual({ dayOfWeek: 3, adherence: null, days: 0 });
    expect(omits).toBe(true);
    // Two doses expected a week. Week 2 took one of them, week 4 neither.
    expect(trend.points.map((p) => p.value)).toEqual(
      Array.from({ length: WEEKS }, (_, week) => (week === 4 ? 0 : week === 2 ? 50 : 100)),
    );
  });

  it("filtered to the Monday-only medication, the note goes away", async () => {
    await seedMondayOnly(4);
    await seedWeekly([]);

    expect((await charts(["mon"])).omits).toBe(false);
    expect((await charts(["wk"])).weekdays[1].adherence).toBeNull();
  });
});

describe("a preset's denominator across a DST change", () => {
  // The window is counted in civil days, so the week containing a transition
  // is 167 or 169 hours long and still seven days. What this pins is the
  // start being a civil-day walk: "today's midnight minus 168 hours" starts
  // an hour early or an hour late, and the doses half an hour either side of
  // the window's first midnight catch it. It does NOT tell the new start from
  // the old `now - 7 * 24h` one, which also measured seven days here; the
  // "counts the window's first day from its local midnight" case above does.
  async function seedDaily() {
    await seedMed("m1");
    await pgDb.seedSchedule({ medicationId: "m1", scheduleKind: "fixed_time", timeOfDay: "08:00" });
  }

  it("spring forward: seven days of 167 hours expect seven (Pacific/Auckland)", async () => {
    // Auckland went from +12 to +13 at 02:00 on Sunday 27 September 2026.
    // 15:00 NZDT on Wednesday 30 September; the window opens at 00:00 NZST
    // on the 23rd.
    vi.setSystemTime(new Date("2026-09-30T02:00:00Z"));
    await seedDaily();
    // 23:30 on the 22nd (NZST): half an hour before the window.
    await pgDb.seedDose({ medicationId: "m1", takenAt: new Date("2026-09-22T11:30:00Z") });
    // 00:30 on the 23rd (NZST): inside it.
    await pgDb.seedDose({ medicationId: "m1", takenAt: new Date("2026-09-22T12:30:00Z") });
    // 08:00 on the 28th (NZDT), after the change.
    await pgDb.seedDose({ medicationId: "m1", takenAt: new Date("2026-09-27T19:00:00Z") });

    const [stat] = await getPerMedicationStats("u1", 7, "Pacific/Auckland");
    const breakdown = await getDoseStatusBreakdown("u1", 7, "Pacific/Auckland");
    const series = await getDailyAdherenceSeries("u1", 7, "Pacific/Auckland");

    expect(analyticsWindow(7, "Pacific/Auckland").from).toEqual(new Date("2026-09-22T12:00:00Z"));
    expect(stat.expectedTotal).toBe(7);
    expect(stat.takenEvents).toBe(2);
    expect(breakdown.expectedTotal).toBe(7);
    expect(breakdown.missedEvents).toBe(5);
    // Seven finished days and today, the transition day among them, once.
    expect(series.map((p) => p.date)).toEqual([
      "2026-09-23",
      "2026-09-24",
      "2026-09-25",
      "2026-09-26",
      "2026-09-27",
      "2026-09-28",
      "2026-09-29",
      "2026-09-30",
    ]);
    // Seven finished days expecting one each; today, the 30th, expects
    // nothing until it is over.
    expect(series.map((p) => p.expectedExact)).toEqual([1, 1, 1, 1, 1, 1, 1, 0]);
  });

  it("fall back: seven days of 169 hours expect seven (America/New_York)", async () => {
    // New York went from -4 to -5 at 02:00 on Sunday 1 November 2026. Noon
    // EST on Wednesday 4 November; the window opens at 00:00 EDT on 28 October.
    vi.setSystemTime(new Date("2026-11-04T17:00:00Z"));
    await seedDaily();
    // 23:30 on 27 October (EDT): before the window.
    await pgDb.seedDose({ medicationId: "m1", takenAt: new Date("2026-10-28T03:30:00Z") });
    // 00:30 on 28 October (EDT): inside it. "Today's midnight minus 168
    // hours" is 01:00 EDT and would lose this one.
    await pgDb.seedDose({ medicationId: "m1", takenAt: new Date("2026-10-28T04:30:00Z") });
    // 08:00 on 2 November (EST), after the change.
    await pgDb.seedDose({ medicationId: "m1", takenAt: new Date("2026-11-02T13:00:00Z") });

    const [stat] = await getPerMedicationStats("u1", 7, "America/New_York");
    const breakdown = await getDoseStatusBreakdown("u1", 7, "America/New_York");
    const series = await getDailyAdherenceSeries("u1", 7, "America/New_York");

    expect(analyticsWindow(7, "America/New_York").from).toEqual(new Date("2026-10-28T04:00:00Z"));
    expect(stat.expectedTotal).toBe(7);
    expect(stat.takenEvents).toBe(2);
    expect(breakdown.expectedTotal).toBe(7);
    expect(breakdown.missedEvents).toBe(5);
    expect(series.map((p) => p.date)).toEqual([
      "2026-10-28",
      "2026-10-29",
      "2026-10-30",
      "2026-10-31",
      "2026-11-01",
      "2026-11-02",
      "2026-11-03",
      "2026-11-04",
    ]);
  });

  it("a medication started on the window's first midnight is expected all seven days", async () => {
    // The lifecycle clamp and the window open on the same instant, so nothing
    // is shaved off the first day on either side of a transition.
    vi.setSystemTime(new Date("2026-09-30T02:00:00Z"));
    await seedMed("m1", { startedAt: new Date("2026-09-22T12:00:00Z") });
    await pgDb.seedSchedule({ medicationId: "m1", scheduleKind: "fixed_time", timeOfDay: "08:00" });

    const [stat] = await getPerMedicationStats("u1", 7, "Pacific/Auckland");

    expect(stat.expectedTotal).toBe(7);
  });
});
