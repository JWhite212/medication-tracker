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

    expect(week.find((p) => p.date === "2026-08-05")).toMatchObject({ credited: 1 });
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

    const day = await point("2026-08-05");

    expect(day.expectedExact).toBe(1.5);
    expect(day.credited).toBe(2);
    expect(day.attributable).toEqual({ credited: 1, expected: 1 });
  });

  it("does not move the headline denominator", async () => {
    // Monday-only over two weeks: two expected, by the average rate
    // (1/7 a day x 14 days), exactly as before.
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
