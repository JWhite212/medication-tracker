// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

vi.mock("$lib/server/db", async () => (await import("../helpers/pg-db")).dbMock);

import { pgDb } from "../helpers/pg-db";
import { inventoryEvents } from "../../../src/lib/server/db/schema";

const {
  getDailyDoseCounts,
  getDailyAdherenceSeries,
  getPerMedicationStats,
  getDoseStatusBreakdown,
  getHourlyDistribution,
} = await import("../../../src/lib/server/analytics");
const { getDoseEvents, getInventoryEvents } =
  await import("../../../src/lib/server/analytics/events");
const { resolveAnalyticsQuery } = await import("../../../src/lib/server/analytics/page-data");

/**
 * The edges of the analytics page's two windows, from the query string to the
 * rows the real queries return.
 *
 * A custom `?from=&to=` used to be two UTC midnights compared inclusively, so
 * the `to` day held only a dose at its first instant and both bounds sat at
 * UTC midnight, not the user's. The previous window shared its last instant
 * (custom) or up to a day (preset) with the current one, so a dose there was
 * counted in both periods.
 *
 * On PGlite because which rows a window admits is a SQL predicate. Each test
 * builds its window with the real `resolveAnalyticsQuery`, so the resolver
 * and the queries are held to one contract: `[from, to)` in civil days.
 */

const NOW = new Date("2026-06-15T12:00:00Z");
const LONG_AGO = new Date("2026-01-01T00:00:00Z");

beforeAll(() => {
  // Date only: faking all timers stalls PGlite.
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterAll(() => {
  vi.useRealTimers();
});

beforeEach(async () => {
  vi.setSystemTime(NOW);
  await pgDb.reset();
  await pgDb.seedUser();
  await pgDb.seedMedication({ scheduleType: "scheduled", startedAt: LONG_AGO });
  await pgDb.seedSchedule({ medicationId: "m1", scheduleKind: "fixed_time", timeOfDay: "08:00" });
});

function windowsFor(search: string, timezone: string, period = 30) {
  const query = resolveAnalyticsQuery(new URLSearchParams(search), period, timezone);
  return { query, current: query.customRange, previous: query.previousRange };
}

const total = (rows: { count: number }[]) => rows.reduce((n, r) => n + r.count, 0);

describe("the last day of a custom range", () => {
  it("counts a dose taken late on the `to` day in every reader", async () => {
    await pgDb.seedDose({ id: "late", takenAt: new Date("2026-06-10T22:30:00Z") });
    const { current } = windowsFor("from=2026-06-01&to=2026-06-10", "UTC");

    expect(total(await getDailyDoseCounts("u1", 30, "UTC", current))).toBe(1);
    expect(total(await getHourlyDistribution("u1", 30, "UTC", current))).toBe(1);
    expect((await getDoseEvents("u1", 30, "UTC", current)).map((r) => r.id)).toEqual(["late"]);
    const [stat] = await getPerMedicationStats("u1", 30, "UTC", current);
    expect(stat.takenEvents).toBe(1);
    expect((await getDoseStatusBreakdown("u1", 30, "UTC", current)).takenEvents).toBe(1);
  });

  it("excludes the first instant of the day after it", async () => {
    await pgDb.seedDose({ id: "last-ms", takenAt: new Date("2026-06-10T23:59:59.999Z") });
    await pgDb.seedDose({ id: "next-day", takenAt: new Date("2026-06-11T00:00:00.000Z") });
    const { current } = windowsFor("from=2026-06-01&to=2026-06-10", "UTC");

    expect((await getDoseEvents("u1", 30, "UTC", current)).map((r) => r.id)).toEqual(["last-ms"]);
    expect(total(await getDailyDoseCounts("u1", 30, "UTC", current))).toBe(1);
  });

  it("closes the inventory ledger on the same edge", async () => {
    const base = {
      userId: "u1",
      medicationId: "m1",
      eventType: "refill" as const,
      quantityChange: 30,
    };
    await pgDb.db.insert(inventoryEvents).values([
      { ...base, id: "late", createdAt: new Date("2026-06-10T22:30:00Z") },
      { ...base, id: "next-day", createdAt: new Date("2026-06-11T00:00:00.000Z") },
    ]);
    const { current } = windowsFor("from=2026-06-01&to=2026-06-10", "UTC");

    expect((await getInventoryEvents("u1", 30, "UTC", current)).map((r) => r.id)).toEqual(["late"]);
  });

  it("expects a dose on every day the range names", async () => {
    const { current } = windowsFor("from=2026-06-01&to=2026-06-10", "UTC");

    const [stat] = await getPerMedicationStats("u1", 30, "UTC", current);
    expect(stat.expectedTotal).toBe(10);
    expect((await getDoseStatusBreakdown("u1", 30, "UTC", current)).expectedTotal).toBe(10);
  });
});

describe("a custom range is the user's own civil days", () => {
  // One requested day, 10 June, east and west of UTC.
  it("east of UTC: Auckland's 10 June starts at 12:00Z on the 9th", async () => {
    await pgDb.seedDose({ id: "before", takenAt: new Date("2026-06-09T11:30:00Z") }); // 23:30 on the 9th
    await pgDb.seedDose({ id: "first", takenAt: new Date("2026-06-09T12:30:00Z") }); // 00:30 on the 10th
    await pgDb.seedDose({ id: "last", takenAt: new Date("2026-06-10T11:30:00Z") }); // 23:30 on the 10th
    await pgDb.seedDose({ id: "after", takenAt: new Date("2026-06-10T12:30:00Z") }); // 00:30 on the 11th
    const tz = "Pacific/Auckland";
    const { current } = windowsFor("from=2026-06-10&to=2026-06-10", tz);

    expect((await getDoseEvents("u1", 30, tz, current)).map((r) => r.id)).toEqual([
      "first",
      "last",
    ]);
    const counts = await getDailyDoseCounts("u1", 30, tz, current);
    expect(counts).toHaveLength(1);
    expect(counts[0].count).toBe(2);
  });

  it("west of UTC: Los Angeles's 10 June ends at 07:00Z on the 11th", async () => {
    await pgDb.seedDose({ id: "before", takenAt: new Date("2026-06-10T06:30:00Z") }); // 23:30 on the 9th
    await pgDb.seedDose({ id: "first", takenAt: new Date("2026-06-10T07:30:00Z") }); // 00:30 on the 10th
    await pgDb.seedDose({ id: "last", takenAt: new Date("2026-06-11T06:30:00Z") }); // 23:30 on the 10th
    await pgDb.seedDose({ id: "after", takenAt: new Date("2026-06-11T07:30:00Z") }); // 00:30 on the 11th
    const tz = "America/Los_Angeles";
    const { current } = windowsFor("from=2026-06-10&to=2026-06-10", tz);

    expect((await getDoseEvents("u1", 30, tz, current)).map((r) => r.id)).toEqual([
      "first",
      "last",
    ]);
    const counts = await getDailyDoseCounts("u1", 30, tz, current);
    expect(counts).toHaveLength(1);
    expect(counts[0].count).toBe(2);
  });
});

describe("the previous period shares nothing with the current one", () => {
  it("custom range: the boundary instant belongs to the current window only", async () => {
    await pgDb.seedDose({ id: "prev-last", takenAt: new Date("2026-05-31T23:59:59.999Z") });
    await pgDb.seedDose({ id: "boundary", takenAt: new Date("2026-06-01T00:00:00.000Z") });
    const { current, previous } = windowsFor("from=2026-06-01&to=2026-06-10", "UTC");

    expect((await getDoseEvents("u1", 30, "UTC", current)).map((r) => r.id)).toEqual(["boundary"]);
    expect((await getDoseEvents("u1", 30, "UTC", previous)).map((r) => r.id)).toEqual([
      "prev-last",
    ]);
  });

  it("custom range: the previous window names as many days as the current one", async () => {
    // 1–10 June is ten days, so the previous window is 22–31 May.
    await pgDb.seedDose({ id: "too-old", takenAt: new Date("2026-05-21T23:00:00Z") });
    await pgDb.seedDose({ id: "prev-first", takenAt: new Date("2026-05-22T01:00:00Z") });
    const { previous } = windowsFor("from=2026-06-01&to=2026-06-10", "UTC");

    expect((await getDoseEvents("u1", 30, "UTC", previous)).map((r) => r.id)).toEqual([
      "prev-first",
    ]);
    const [stat] = await getPerMedicationStats("u1", 30, "UTC", previous);
    expect(stat.expectedTotal).toBe(10);
  });

  it("preset: a dose on the current window's first morning is not also in the previous one", async () => {
    // NOW is 12:00 on 15 June, so a 7-day preset starts at midnight on the
    // 8th. `now - 7d` is 12:00 on the 8th, where the previous window used to
    // end: this 06:00 dose sat inside both.
    await pgDb.seedDose({ id: "first-morning", takenAt: new Date("2026-06-08T06:00:00Z") });
    await pgDb.seedDose({ id: "day-before", takenAt: new Date("2026-06-07T20:00:00Z") });
    const { current, previous } = windowsFor("period=7", "UTC");
    expect(current).toBeUndefined();

    const currentRows = await getDoseEvents("u1", 7, "UTC");
    const previousRows = await getDoseEvents("u1", 7, "UTC", previous);

    expect(currentRows.map((r) => r.id)).toEqual(["first-morning"]);
    expect(previousRows.map((r) => r.id)).toEqual(["day-before"]);
    expect(total(await getDailyDoseCounts("u1", 7, "UTC"))).toBe(1);
    expect(total(await getDailyDoseCounts("u1", 7, "UTC", previous))).toBe(1);
  });

  it("preset: every dose in the last two periods lands in exactly one of them", async () => {
    const tz = "Pacific/Auckland";
    // One dose every 5 hours across the 15 days before NOW.
    for (let h = 0; h < 15 * 24; h += 5) {
      await pgDb.seedDose({ id: `d${h}`, takenAt: new Date(NOW.getTime() - h * 3_600_000) });
    }
    const { previous } = windowsFor("period=7", tz);

    const currentIds = (await getDoseEvents("u1", 7, tz)).map((r) => r.id);
    const previousIds = (await getDoseEvents("u1", 7, tz, previous)).map((r) => r.id);

    expect(currentIds.filter((id) => previousIds.includes(id))).toEqual([]);
    // Adjacent as well as disjoint: nothing between the two is dropped. The
    // current window starts at Auckland midnight on 9 June (12:00Z on the
    // 8th) and the previous one seven civil days before that.
    const from = new Date("2026-06-01T12:00:00Z").getTime();
    const expected = [];
    for (let h = 0; h < 15 * 24; h += 5) {
      if (NOW.getTime() - h * 3_600_000 >= from) expected.push(`d${h}`);
    }
    expect([...currentIds, ...previousIds].sort()).toEqual(expected.sort());
  });
});

describe("the daily series names every day the window admits", () => {
  it("ends on the `to` day and carries its doses", async () => {
    await pgDb.seedDose({ takenAt: new Date("2026-06-10T22:30:00Z") });
    const { current } = windowsFor("from=2026-06-01&to=2026-06-10", "UTC");

    const series = await getDailyAdherenceSeries("u1", 30, "UTC", current);

    expect(series).toHaveLength(10);
    expect(series[0].date).toBe("2026-06-01");
    expect(series.at(-1)).toMatchObject({ date: "2026-06-10", doseCount: 1, adherence: 100 });
  });

  it("has one point for a one-day range, in the user's zone", async () => {
    await pgDb.seedDose({ takenAt: new Date("2026-06-10T11:30:00Z") }); // 23:30 on the 10th
    const tz = "Pacific/Auckland";
    const { current } = windowsFor("from=2026-06-10&to=2026-06-10", tz);

    const series = await getDailyAdherenceSeries("u1", 30, tz, current);

    expect(series.map((p) => [p.date, p.doseCount])).toEqual([["2026-06-10", 1]]);
  });

  it("counts civil days across a spring-forward", async () => {
    // Europe/London loses an hour on 29 March: 28–30 March is 71 hours.
    const tz = "Europe/London";
    const { current } = windowsFor("from=2026-03-28&to=2026-03-30", tz);

    const series = await getDailyAdherenceSeries("u1", 30, tz, current);

    expect(series.map((p) => p.date)).toEqual(["2026-03-28", "2026-03-29", "2026-03-30"]);
  });

  it("has a point for every date the dose counts return", async () => {
    const tz = "America/Los_Angeles";
    for (let h = 0; h < 12 * 24; h += 7) {
      await pgDb.seedDose({ takenAt: new Date(Date.UTC(2026, 5, 1, h)) });
    }
    const { current } = windowsFor("from=2026-06-03&to=2026-06-09", tz);

    const series = await getDailyAdherenceSeries("u1", 30, tz, current);
    const counts = await getDailyDoseCounts("u1", 30, tz, current);

    expect(series).toHaveLength(7);
    const seriesTotal = series.reduce((n, p) => n + p.doseCount, 0);
    expect(seriesTotal).toBe(total(counts));
    expect(seriesTotal).toBeGreaterThan(0);
  });
});
