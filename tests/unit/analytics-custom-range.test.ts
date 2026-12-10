import { describe, it, expect, vi } from "vitest";

// composeAnalyticsPageData is pure; unusedDb throws if anything reaches the db.
vi.mock("$lib/server/db", async () => (await import("./helpers/fake-db")).unusedDb);

import {
  composeAnalyticsPageData,
  resolveAnalyticsQuery,
  type AnalyticsCompositionInputs,
} from "$lib/server/analytics/page-data";
import { emptyDetailInputs } from "./helpers/analytics-detail-fixture";
import { buildHeatmapDays } from "$lib/utils/heatmap";

/**
 * A custom From/To range replaced the preset period in every query, but the
 * payload carried only `period`, so the page kept labelling, heatmapping and
 * toggling the preset: January's numbers sat under "Doses (30 days)", with
 * the 30d Toggle pressed and a heatmap of the last 30 days ending today, all
 * of it 0 because no January key falls inside that span.
 */

function composeFor(search: string, defaultPeriod = 30) {
  const query = resolveAnalyticsQuery(new URLSearchParams(search), defaultPeriod, "Europe/London");
  return composeAnalyticsPageData({
    timezone: "Europe/London",
    period: query.period,
    customRange: query.customRange,
    fromParam: query.fromParam,
    toParam: query.toParam,
    medicationIds: undefined,
    medicationOptions: [],
    dailyCounts: [],
    medStats: [],
    hourly: [],
    dayOfWeek: [],
    sideEffects: { frequency: [] },
    dailyAdherence: [],
    statusBreakdown: {},
    scheduleVariance: [],
    schedulesByMed: new Map(),
    prevDailyCounts: [],
    prevMedStats: [],
    refillForecast: [],
    ...emptyDetailInputs,
  } as unknown as AnalyticsCompositionInputs);
}

describe("the analytics payload under a custom range", () => {
  it("names the picked days and counts both ends", () => {
    const page = composeFor("from=2026-01-01&to=2026-01-31");
    expect(page.range).toEqual({ fromKey: "2026-01-01", toKey: "2026-01-31", days: 31 });
    // period is untouched: the queries and the preset path still read it.
    expect(page.period).toBe(30);
  });

  it("counts a one-day range as one day", () => {
    expect(composeFor("from=2026-03-29&to=2026-03-29").range).toEqual({
      fromKey: "2026-03-29",
      toKey: "2026-03-29",
      days: 1,
    });
  });

  it("names the picked days when the user's midnight is not UTC's", () => {
    // London is on BST in June, so 1 June starts at 23:00Z on 31 May. Read
    // back in UTC the range would be labelled 31 May – 10 June.
    expect(composeFor("from=2026-06-01&to=2026-06-10").range).toEqual({
      fromKey: "2026-06-01",
      toKey: "2026-06-10",
      days: 10,
    });
  });

  it("is null under a preset, or when the range does not apply", () => {
    for (const search of [
      "",
      "period=7",
      "from=2026-01-01", // one bound is not a range
      "to=2026-01-31",
      "from=2026-02-01&to=2026-01-01", // inverted: echoed, not applied
      "from=nonsense&to=2026-01-31",
    ]) {
      expect(composeFor(search).range, search).toBeNull();
    }
  });
});

describe("resolveAnalyticsQuery's windows", () => {
  const resolve = (search: string, tz: string, now: string, period = 30) =>
    resolveAnalyticsQuery(new URLSearchParams(search), period, tz, new Date(now));

  it("reads from/to as civil days in the user's zone, with an exclusive end", () => {
    const east = resolve("from=2026-06-10&to=2026-06-10", "Pacific/Auckland", "2026-06-15T12:00Z");
    expect(east.customRange).toEqual({
      from: new Date("2026-06-09T12:00:00Z"),
      to: new Date("2026-06-10T12:00:00Z"),
    });
    const west = resolve(
      "from=2026-06-10&to=2026-06-10",
      "America/Los_Angeles",
      "2026-06-15T12:00Z",
    );
    expect(west.customRange).toEqual({
      from: new Date("2026-06-10T07:00:00Z"),
      to: new Date("2026-06-11T07:00:00Z"),
    });
  });

  it("ends the previous window where the current one starts, the same number of days long", () => {
    // London, 26 Oct – 1 Nov 2026: seven days in GMT. The seven before them
    // hold the fall-back on the 25th, so the previous window is 169 hours and
    // still starts on a local midnight (23:00Z on the 18th, in BST).
    const q = resolve("from=2026-10-26&to=2026-11-01", "Europe/London", "2026-11-06T12:00Z");
    expect(q.previousRange).toEqual({
      from: new Date("2026-10-18T23:00:00Z"),
      to: q.customRange!.from,
    });
    expect(q.customRange!.from).toEqual(new Date("2026-10-26T00:00:00Z"));
  });

  it("starts a preset on the civil day `period` days back, across a transition", () => {
    // 00:30 local on 9 March in New York, the day after the spring-forward.
    // `now - 7 * 24h` is 23:30 on 1 March local, the wrong civil day; counted
    // in day keys the current window starts on the 2nd and the previous one
    // covers 23 Feb – 1 March.
    const q = resolve("period=7", "America/New_York", "2026-03-09T04:30:00Z", 7);
    expect(q.customRange).toBeUndefined();
    expect(q.previousRange).toEqual({
      from: new Date("2026-02-23T05:00:00Z"),
      to: new Date("2026-03-02T05:00:00Z"),
    });
  });

  it("exposes the one window start and today's key, both in the user's zone", () => {
    // 13:00Z on 15 June is 01:00 on the 16th in Auckland (UTC+12).
    const preset = resolve("period=7", "Pacific/Auckland", "2026-06-15T13:00:00Z", 7);
    expect(preset.todayKey).toBe("2026-06-16");
    // The clock itself, for the queries that stop at "today".
    expect(preset.asOf).toEqual(new Date("2026-06-15T13:00:00Z"));
    // Local midnight on the 9th, seven civil days back: the instant the
    // previous window ends on, and what every query is handed as `from`.
    expect(preset.windowStart).toEqual(new Date("2026-06-08T12:00:00Z"));
    expect(preset.previousRange.to).toEqual(preset.windowStart);

    const custom = resolve(
      "from=2026-06-10&to=2026-06-12",
      "Pacific/Auckland",
      "2026-06-15T13:00:00Z",
    );
    expect(custom.windowStart).toEqual(custom.customRange!.from);
  });

  it("takes its 'no later than tomorrow' ceiling from the user's day, not UTC's", () => {
    // 13:00Z on 15 June is 01:00 on the 16th in Auckland, where tomorrow is
    // the 17th. Measured from UTC's day the 17th would be refused.
    expect(
      resolve("from=2026-06-01&to=2026-06-17", "Pacific/Auckland", "2026-06-15T13:00:00Z").toParam,
    ).toBe("2026-06-17");
    expect(
      resolve("from=2026-06-01&to=2026-06-18", "Pacific/Auckland", "2026-06-15T13:00:00Z").toParam,
    ).toBeNull();
    // 03:00Z on 15 June is 20:00 on the 14th in Los Angeles, where tomorrow
    // is the 15th. Measured from UTC's day the 16th would be let through.
    expect(
      resolve("from=2026-06-01&to=2026-06-16", "America/Los_Angeles", "2026-06-15T03:00:00Z")
        .toParam,
    ).toBeNull();
  });

  it("applies only bare, real calendar days", () => {
    const now = "2026-06-15T12:00:00Z";
    for (const bad of ["2026-06-10T08:00:00Z", "2026-02-30", "10/06/2026"]) {
      const q = resolve(`from=2026-06-01&to=${encodeURIComponent(bad)}`, "UTC", now);
      expect(q.customRange, bad).toBeUndefined();
      expect(q.toParam, bad).toBeNull();
    }
  });
});

describe("buildHeatmapDays with an end key", () => {
  it("ends on the key instead of today, in any zone", () => {
    const now = new Date("2026-11-06T10:00:00Z");
    for (const tz of ["UTC", "Pacific/Auckland", "America/Los_Angeles"]) {
      const days = buildHeatmapDays(31, tz, now, "2026-01-31");
      expect(days, tz).toHaveLength(31);
      expect(days[0].date, tz).toBe("2026-01-01");
      expect(days.at(-1)!.date, tz).toBe("2026-01-31");
    }
  });

  it("walks whole civil days across a DST transition", () => {
    // Europe/London springs forward on 2026-03-29.
    const days = buildHeatmapDays(3, "Europe/London", new Date(), "2026-03-30");
    expect(days.map((d) => d.date)).toEqual(["2026-03-28", "2026-03-29", "2026-03-30"]);
    // 2026-03-28 is a Saturday.
    expect(days.map((d) => d.row)).toEqual([6, 0, 1]);
  });

  it("keeps ending today when no key is given", () => {
    const now = new Date("2026-04-15T10:00:00Z");
    expect(buildHeatmapDays(2, "UTC", now).map((d) => d.date)).toEqual([
      "2026-04-14",
      "2026-04-15",
    ]);
  });
});
