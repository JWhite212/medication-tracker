// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

vi.mock("$lib/server/db", async () => (await import("../helpers/pg-db")).dbMock);

import { pgDb } from "../helpers/pg-db";

const { getDailyAdherenceSeries, getDoseStatusBreakdown, getPerMedicationStats } =
  await import("../../../src/lib/server/analytics");
const { bucketTrend } = await import("../../../src/lib/utils/trend-chart");
const { shiftDayKey } = await import("../../../src/lib/utils/time");

/**
 * Two kinds of schedule that are not "n doses every day", through the real
 * queries:
 *
 * - **A fixed time on named weekdays.** The headline and the clinician PDF
 *   spread it as a share of the week and rounded, so the same window could
 *   expect one dose more or fewer than it held of those weekdays.
 * - **An interval longer than a day.** Charged a fraction daily and credited
 *   a whole dose on one day, it drew misses nobody made.
 *
 * East of UTC, so a day taken in UTC is the wrong civil day and weekday.
 */
const TZ = "Pacific/Auckland";
const nz = (day: string, time: string) => new Date(`${day}T${time}:00+12:00`);
// Friday 21 August 2026, 09:00 in Auckland (NZST, UTC+12, no DST in range).
const NOW = nz("2026-08-21", "09:00");
const LONG_AGO = new Date("2026-01-01T00:00:00Z");
const range = (fromDay: string, toDayExclusive: string) => ({
  from: nz(fromDay, "00:00"),
  to: nz(toDayExclusive, "00:00"),
});

beforeAll(() => {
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

describe("a dose on named weekdays is counted on those days", () => {
  async function seedMondayOnly(over: Parameters<typeof pgDb.seedMedication>[0] = {}) {
    await seedMed("mon", over);
    await pgDb.seedSchedule({
      medicationId: "mon",
      scheduleKind: "fixed_time",
      timeOfDay: "08:00",
      daysOfWeek: [1],
    });
  }
  const takeOn = async (daysKeys: string[]) => {
    for (const day of daysKeys) {
      await pgDb.seedDose({ medicationId: "mon", takenAt: nz(day, "08:00") });
    }
  };
  const mondaysFrom = (first: string, count: number) =>
    Array.from({ length: count }, (_, i) => shiftDayKey(first, i * 7));

  it("expects 12 of the 12 Mondays in 90 days that start on a Tuesday", async () => {
    // A seventh of a dose a day over 90 days rounds to 13: every Monday
    // taken read "92.3%, Missed 1".
    await seedMondayOnly();
    await takeOn(mondaysFrom("2026-05-18", 12));
    const window = range("2026-05-12", "2026-08-10");

    const [stat] = await getPerMedicationStats("u1", 90, TZ, window);
    const breakdown = await getDoseStatusBreakdown("u1", 90, TZ, window);

    expect(stat).toMatchObject({ expectedTotal: 12, scoredTakenEvents: 12, adherence: 100 });
    expect(breakdown).toMatchObject({ expectedTotal: 12, missedEvents: 0, adherencePercent: 100 });
  });

  it("expects 5 of the 5 Mondays in 30 days that start on one, and no overuse", async () => {
    // The share rounds to 4, so five doses of four printed "Overuse: 25%" on
    // the clinician PDF for a patient who took exactly what was prescribed.
    await seedMondayOnly();
    await takeOn(mondaysFrom("2026-06-01", 5));
    const window = range("2026-06-01", "2026-07-01");

    const [stat] = await getPerMedicationStats("u1", 30, TZ, window);
    const breakdown = await getDoseStatusBreakdown("u1", 30, TZ, window);

    expect(stat).toMatchObject({ expectedTotal: 5, adherence: 100, overuse: 0 });
    expect(breakdown).toMatchObject({ expectedTotal: 5, overusePercent: 0 });
  });

  it("shows the Monday that was missed", async () => {
    // Four of five read 100% and no miss against an expectation of four.
    await seedMondayOnly();
    await takeOn(mondaysFrom("2026-06-01", 4));
    const window = range("2026-06-01", "2026-07-01");

    const [stat] = await getPerMedicationStats("u1", 30, TZ, window);
    const breakdown = await getDoseStatusBreakdown("u1", 30, TZ, window);

    expect(stat).toMatchObject({ expectedTotal: 5, adherence: 80 });
    expect(breakdown.missedEvents).toBe(1);
  });

  it("agrees with the daily series, which already counted by day", async () => {
    await seedMondayOnly();
    const window = range("2026-05-12", "2026-08-10");

    const [stat] = await getPerMedicationStats("u1", 90, TZ, window);
    const series = await getDailyAdherenceSeries("u1", 90, TZ, window);

    expect(series.reduce((sum, p) => sum + p.expectedExact, 0)).toBe(stat.expectedTotal);
  });

  it("does not charge a named day the medication only existed for part of", async () => {
    // Added at 14:00 on Monday 1 June, archived at 07:00 on Monday 22 June:
    // the 8th and 15th are the only whole Mondays it was running.
    await seedMondayOnly({
      startedAt: nz("2026-06-01", "14:00"),
      archivedAt: nz("2026-06-22", "07:00"),
      isArchived: true,
    });

    const [stat] = await getPerMedicationStats("u1", 30, TZ, range("2026-06-01", "2026-07-01"), {
      includeAsNeeded: true,
    });

    expect(stat.expectedTotal).toBe(2);
  });

  it("adds named days to an every-day row on the same medication", async () => {
    // Once every day, and a second dose on Monday, Wednesday and Friday,
    // over a fortnight from a Monday: 14 + 6.
    await seedMed("mix");
    await pgDb.seedSchedule({
      medicationId: "mix",
      scheduleKind: "fixed_time",
      timeOfDay: "08:00",
    });
    await pgDb.seedSchedule({
      medicationId: "mix",
      scheduleKind: "fixed_time",
      timeOfDay: "20:00",
      daysOfWeek: [1, 3, 5],
    });

    const [stat] = await getPerMedicationStats("u1", 14, TZ, range("2026-06-01", "2026-06-15"));

    expect(stat.expectedTotal).toBe(20);
  });

  it("leaves an every-day and an interval medication exactly as they were", async () => {
    await seedMed("daily");
    await pgDb.seedSchedule({
      medicationId: "daily",
      scheduleKind: "fixed_time",
      timeOfDay: "08:00",
    });
    await seedMed("tds");
    await pgDb.seedSchedule({
      medicationId: "tds",
      scheduleKind: "interval",
      timeOfDay: null,
      intervalHours: "8",
    });
    await seedMed("weekly", { scheduleIntervalHours: "168" });

    const stats = await getPerMedicationStats("u1", 30, TZ, range("2026-06-01", "2026-07-01"));
    const expected = Object.fromEntries(stats.map((s) => [s.medicationId, s.expectedTotal]));

    expect(expected).toEqual({ daily: 30, tds: 90, weekly: 4 });
  });

  it("does not charge today's named weekday on a preset", async () => {
    // Fridays only, and today is a Friday at 09:00: the 7d preset holds one
    // finished Friday, the 14th.
    await seedMed("fri");
    await pgDb.seedSchedule({
      medicationId: "fri",
      scheduleKind: "fixed_time",
      timeOfDay: "08:00",
      daysOfWeek: [5],
    });

    const [stat] = await getPerMedicationStats("u1", 7, TZ, { asOf: NOW });

    expect(stat.expectedTotal).toBe(1);
  });
});

describe("a medication on an interval longer than a day, taken as prescribed", () => {
  const FIRST = "2026-05-11";
  async function seedInterval(hours: string, doseDays: string[]) {
    await seedMed("sparse");
    await pgDb.seedSchedule({
      medicationId: "sparse",
      scheduleKind: "interval",
      timeOfDay: null,
      intervalHours: hours,
    });
    for (const day of doseDays) {
      await pgDb.seedDose({ medicationId: "sparse", takenAt: nz(day, "09:00") });
    }
  }
  const every = (step: number, from: string, untilExclusive: string) => {
    const out: string[] = [];
    for (let day = from; day < untilExclusive; day = shiftDayKey(day, step)) out.push(day);
    return out;
  };

  it.each([
    ["on the days its periods close", shiftDayKey(FIRST, 1)],
    ["on the days between them", FIRST],
  ])("draws every week of a 48h medication at 100%%, dosing %s", async (_label, firstDose) => {
    // 98 days, pooled by week: each week expects 3.5 and holds 3 or 4 doses,
    // which drew 86, 100, 86, 100 for a patient who missed nothing.
    const end = shiftDayKey(FIRST, 98);
    await seedInterval("48", every(2, firstDose, end));

    const plan = bucketTrend(await getDailyAdherenceSeries("u1", 98, TZ, range(FIRST, end)));

    expect(plan.size).toBe(7);
    expect(plan.points.map((p) => p.value)).toEqual(Array(14).fill(100));
  });

  it("still shows the one dose of a 48h medication that was missed", async () => {
    const end = shiftDayKey(FIRST, 98);
    const doses = every(2, FIRST, end);
    doses.splice(10, 1);
    await seedInterval("48", doses);

    const plan = bucketTrend(await getDailyAdherenceSeries("u1", 98, TZ, range(FIRST, end)));
    const values = plan.points.map((p) => p.value);

    expect(values.filter((v) => v !== 100)).toHaveLength(1);
    expect(values.filter((v) => v === 100)).toHaveLength(13);
  });

  it("ends a weekly medication's trend on a gap, not on 0%", async () => {
    // 100 days: fourteen whole weeks and two days over. Those two days
    // expected two sevenths of a dose and held none, which drew 0%.
    const end = shiftDayKey(FIRST, 100);
    await seedInterval("168", every(7, shiftDayKey(FIRST, 2), end));

    const plan = bucketTrend(await getDailyAdherenceSeries("u1", 100, TZ, range(FIRST, end)));

    expect(plan.points.map((p) => p.value)).toEqual([...Array(14).fill(100), null]);
  });

  it("draws the days between doses as gaps on the daily chart", async () => {
    // A fortnight of a 48h medication read 100, 0, 100, 0, ... with a
    // "lowest 0%" beside it.
    const end = shiftDayKey(FIRST, 14);
    await seedInterval("48", every(2, FIRST, end));

    const series = await getDailyAdherenceSeries("u1", 14, TZ, range(FIRST, end));
    const plan = bucketTrend(series);

    expect(plan.size).toBe(1);
    expect(plan.points.map((p) => p.value)).toEqual(
      Array.from({ length: 14 }, (_, i) => (i % 2 === 1 ? 100 : null)),
    );
    // The stat card's sparkline plots only the days that expected something.
    expect(series.filter((p) => p.expectedExact > 0).map((p) => p.adherence)).toEqual(
      Array(7).fill(100),
    );
  });

  it("leaves today's dose out until the day is over", async () => {
    // Weekly, taken this morning (Friday 21st), nothing before: the period
    // that closed yesterday is a miss today and settled tomorrow.
    await seedInterval("168", ["2026-08-21"]);

    const series = await getDailyAdherenceSeries("u1", 7, TZ, { asOf: NOW });

    expect(series.at(-1)).toMatchObject({ finished: false, doseCount: 1, expectedExact: 0 });
    expect(series.at(-2)).toMatchObject({ expectedExact: 1, credited: 0 });
  });
});
