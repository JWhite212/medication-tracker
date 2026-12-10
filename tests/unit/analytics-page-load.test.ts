import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AnalyticsFilter, InsightInputs } from "$lib/server/analytics";

/**
 * Characterization harness for the analytics page load.
 *
 * Everything between the awaits and the `return` in
 * `src/routes/(app)/analytics/+page.server.ts` is pure composition:
 * query-param resolution, the previous-period window, scheduledHours
 * extraction, the dose/adherence aggregates, and the buildInsights and
 * trends assembly. None of it had a test at any depth.
 *
 * These tests deliberately drive `load` rather than any extracted
 * helper, so they keep passing byte-identical when the composition
 * moves into its own module. A test written against the new module
 * could not exist before the move, and so could not witness it.
 */

// The load reads the clock for the default previous-period window and for
// the date params' "no later than tomorrow" ceiling, so it is frozen.
const NOW = new Date("2026-08-21T12:00:00Z");
// Local (UTC) midnight 90 civil days before NOW's date: the default preset.
const PRESET_90_START = new Date("2026-05-23T00:00:00Z");
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(NOW);

type MedOption = { id: string; name: string; colour: string; isArchived: boolean };
type Schedule = { medicationId: string; scheduleKind: string; timeOfDay: string | null };
type MedStat = {
  medicationId: string;
  medicationName: string;
  adherence: number;
  expectedTotal: number;
};
type Refill = { medicationId: string; severity: string };

const data = {
  medicationOptions: [] as MedOption[],
  dailyCounts: [] as { date: string; count: number }[],
  prevDailyCounts: [] as { date: string; count: number }[],
  medStats: [] as MedStat[],
  prevMedStats: [] as MedStat[],
  hourly: [] as { hour: number; count: number }[],
  dayOfWeek: [] as { dayOfWeek: number; count: number }[],
  sideEffects: { frequency: [] as { name: string; count: number }[] },
  schedulesByMed: new Map<string, Schedule[]>(),
  refills: [] as Refill[],
};

type QueryCall = { userId: string; days: number; timezone: string; filter?: AnalyticsFilter };
const dailyCountsCalls: QueryCall[] = [];
const medStatsCalls: QueryCall[] = [];
const hourlyCalls: QueryCall[] = [];
// The detail sections' own queries. They return nothing here (their
// derivations are covered in analytics-detail*.test.ts) but what the load
// HANDS them is recorded: a section fed the previous window, every
// medication, or UTC days still renders, just about the wrong doses.
const allMedStatsCalls: QueryCall[] = [];
const doseEventsCalls: QueryCall[] = [];
const inventoryEventsCalls: QueryCall[] = [];
const medicationFactsCalls: { userId: string; filter?: AnalyticsFilter }[] = [];
const insightInputs: InsightInputs[] = [];

vi.mock("$lib/server/db", async () => (await import("./helpers/fake-db")).unusedDb);

vi.mock("$lib/server/medications", () => ({
  getMedicationOptions: async () => data.medicationOptions,
}));

vi.mock("$lib/server/inventory", () => ({
  getRefillForecast: async () => data.refills,
}));

// The raw rows behind the detail sections. Their derivations are covered in
// analytics-detail.test.ts; here they are empty so this file stays about the
// composition it characterises. Call 1 of getDoseEvents is the current
// window and call 2 the previous one, in the Promise.all's source order.
vi.mock("$lib/server/analytics/events", () => ({
  getDoseEvents: async (
    userId: string,
    days: number,
    timezone: string,
    filter?: AnalyticsFilter,
  ) => {
    doseEventsCalls.push({ userId, days, timezone, filter });
    return [];
  },
  getInventoryEvents: async (
    userId: string,
    days: number,
    timezone: string,
    filter?: AnalyticsFilter,
  ) => {
    inventoryEventsCalls.push({ userId, days, timezone, filter });
    return [];
  },
  getMedicationFacts: async (userId: string, filter?: AnalyticsFilter) => {
    medicationFactsCalls.push({ userId, filter });
    return [];
  },
}));

vi.mock("$lib/server/schedules", () => ({
  getSchedulesForUser: async () => data.schedulesByMed,
}));

// The eight query functions are replaced; the four pure ones
// (buildInsights, calculateStreak, calculateTrend, resolveMedicationFilter)
// keep their real implementations so the composition is measured against
// real arithmetic, with buildInsights' argument captured for assertions.
vi.mock("$lib/server/analytics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("$lib/server/analytics")>();
  return {
    ...actual,
    // Call 1 is the current window, call 2 the previous one: the load
    // builds both inside a single Promise.all array literal, whose call
    // expressions evaluate in source order.
    getDailyDoseCounts: async (
      userId: string,
      days: number,
      timezone: string,
      filter?: AnalyticsFilter,
    ) => {
      dailyCountsCalls.push({ userId, days, timezone, filter });
      return dailyCountsCalls.length === 1 ? data.dailyCounts : data.prevDailyCounts;
    },
    getPerMedicationStats: async (
      userId: string,
      days: number,
      timezone: string,
      filter?: AnalyticsFilter,
      options?: { includeAsNeeded?: boolean },
    ) => {
      // The every-medication call that feeds the detail sections is a third
      // call, told apart by its option so the two windows keep indexes 0 and 1.
      if (options?.includeAsNeeded) {
        allMedStatsCalls.push({ userId, days, timezone, filter });
        return [];
      }
      medStatsCalls.push({ userId, days, timezone, filter });
      return medStatsCalls.length === 1 ? data.medStats : data.prevMedStats;
    },
    getHourlyDistribution: async (
      userId: string,
      days: number,
      timezone: string,
      filter?: AnalyticsFilter,
    ) => {
      hourlyCalls.push({ userId, days, timezone, filter });
      return data.hourly;
    },
    getDayOfWeekDistribution: async () => data.dayOfWeek,
    getSideEffectStats: async () => data.sideEffects,
    getDailyAdherenceSeries: async () => [],
    getDoseStatusBreakdown: async () => ({}),
    getScheduleVariance: async () => [],
    buildInsights: (input: InsightInputs) => {
      insightInputs.push(input);
      return actual.buildInsights(input);
    },
  };
});

const { load } = await import("../../src/routes/(app)/analytics/+page.server");

type Trend = { direction: string; percent: number };
type LoadData = {
  scheduledHours: number[];
  streak: number;
  period: number;
  totalDoses: number;
  avgAdherence: number;
  trends: {
    doses: Trend;
    adherence: Trend;
    perMedication: { medicationId: string; trend: Trend }[];
  };
  from: string;
  to: string;
  range: { fromKey: string; toKey: string; days: number } | null;
  medications: MedOption[];
  selectedMedIds: string[];
};

async function runLoad(query = "", heatmapPeriod = 90, timezone = "UTC"): Promise<LoadData> {
  return (await load({
    locals: { user: { id: "u1", timezone } },
    parent: async () => ({ preferences: { heatmapPeriod } }),
    url: new URL(`http://localhost/analytics${query}`),
  } as never)) as LoadData;
}

beforeEach(() => {
  vi.setSystemTime(NOW);
  data.medicationOptions = [
    { id: "med-a", name: "A", colour: "#111111", isArchived: false },
    { id: "med-b", name: "B", colour: "#222222", isArchived: false },
  ];
  data.dailyCounts = [];
  data.prevDailyCounts = [];
  data.medStats = [];
  data.prevMedStats = [];
  data.hourly = [];
  data.dayOfWeek = [];
  data.sideEffects = { frequency: [] };
  data.schedulesByMed = new Map();
  data.refills = [];
  dailyCountsCalls.length = 0;
  medStatsCalls.length = 0;
  hourlyCalls.length = 0;
  allMedStatsCalls.length = 0;
  doseEventsCalls.length = 0;
  inventoryEventsCalls.length = 0;
  medicationFactsCalls.length = 0;
  insightInputs.length = 0;
});

describe("analytics load: period resolution", () => {
  it("uses the heatmapPeriod preference when no period param is given", async () => {
    const d = await runLoad("", 30);
    expect(d.period).toBe(30);
    expect(dailyCountsCalls[0].days).toBe(30);
  });

  it("honours a period param from the allowed set", async () => {
    const d = await runLoad("?period=7", 30);
    expect(d.period).toBe(7);
    expect(dailyCountsCalls[0].days).toBe(7);
  });

  it("falls back to the preference for a period outside the allowed set", async () => {
    const d = await runLoad("?period=45", 30);
    expect(d.period).toBe(30);
  });

  it("passes the resolved period to every windowed query", async () => {
    await runLoad("?period=365", 30);
    expect(medStatsCalls[0].days).toBe(365);
    expect(hourlyCalls[0].days).toBe(365);
  });

  it("clamps a stored heatmapPeriod that predates the API's 1-3650 bound", async () => {
    // heatmapPeriod has no form door of its own -- the only way a row
    // gets an out-of-range value today is the /api/v1 door, but a row
    // written before that door was bounded is still sitting there.
    const tooLarge = await runLoad("", 999_999);
    expect(tooLarge.period).toBe(3650);

    const tooSmall = await runLoad("", 0);
    expect(tooSmall.period).toBe(1);
  });

  it("does not clamp a valid period param even when the stored preference is out of range", async () => {
    const d = await runLoad("?period=7", 999_999);
    expect(d.period).toBe(7);
  });
});

describe("analytics load: one preset boundary per request", () => {
  // Each query used to work the preset start out again from its own clock, so
  // a load running across local midnight had queries a day apart. The load
  // now resolves it once and every windowed query is handed the same instant.
  it("hands every windowed query the same preset start, and no end", async () => {
    await runLoad("?period=7");

    const start = new Date("2026-08-14T00:00:00Z");
    for (const call of [dailyCountsCalls[0], medStatsCalls[0], hourlyCalls[0]]) {
      expect(call.filter?.from).toEqual(start);
      expect(call.filter?.to).toBeUndefined();
    }
    // ...which is the instant the previous window ends on.
    expect(dailyCountsCalls[1].filter?.to).toEqual(start);
  });

  it("hands the current window's queries the request's one clock", async () => {
    // The stats and the series stop at "today"; each reading its own clock,
    // a load across local midnight had them a day of expected doses apart.
    for (const query of ["?period=7", "?from=2026-08-01&to=2026-08-21"]) {
      dailyCountsCalls.length = 0;
      medStatsCalls.length = 0;
      allMedStatsCalls.length = 0;
      await runLoad(query);
      for (const call of [dailyCountsCalls[0], medStatsCalls[0], allMedStatsCalls[0]]) {
        expect(call.filter?.asOf).toEqual(NOW);
      }
      // The previous window too: a range of just tomorrow has today as its
      // previous period, and "is today finished" must have one answer.
      expect(medStatsCalls[1].filter?.asOf).toEqual(NOW);
      expect(dailyCountsCalls[1].filter?.asOf).toEqual(NOW);
    }
  });

  it("does not turn a preset into a custom range on the page", async () => {
    // The filter has a `from` either way; only `customRange` says "custom".
    const d = await runLoad("?period=7");
    expect(d.range).toBeNull();
    expect(d.from).toBe("");
    expect(d.to).toBe("");
  });
});

describe("analytics load: date range params", () => {
  it("applies a custom range to the queries and echoes the raw strings back", async () => {
    const d = await runLoad("?from=2026-08-01&to=2026-08-10");
    expect(dailyCountsCalls[0].filter?.from).toEqual(new Date("2026-08-01T00:00:00Z"));
    // Exclusive: the start of the day AFTER the one picked, so the whole of
    // 10 August is inside the range.
    expect(dailyCountsCalls[0].filter?.to).toEqual(new Date("2026-08-11T00:00:00Z"));
    expect(d.from).toBe("2026-08-01");
    expect(d.to).toBe("2026-08-10");
  });

  // From here on "not applied as a range" means the queries got the PRESET
  // window: `from` is the preset's own start (the load resolves it once and
  // hands it over, so `from` is never undefined) and there is no `to`. These
  // used to assert `from` undefined, which was true only while each query
  // recomputed the preset start itself.
  it("echoes a lone valid `from` without applying it as a range", async () => {
    const d = await runLoad("?from=2026-08-01");
    expect(dailyCountsCalls[0].filter?.from).toEqual(PRESET_90_START);
    expect(dailyCountsCalls[0].filter?.to).toBeUndefined();
    expect(d.range).toBeNull();
    expect(d.from).toBe("2026-08-01");
    expect(d.to).toBe("");
  });

  it("drops an unparseable date rather than throwing", async () => {
    const d = await runLoad("?from=not-a-date&to=2026-08-10");
    expect(dailyCountsCalls[0].filter?.from).toEqual(PRESET_90_START);
    expect(dailyCountsCalls[0].filter?.to).toBeUndefined();
    expect(d.from).toBe("");
    expect(d.to).toBe("2026-08-10");
  });

  it("rejects a date earlier than the 2020 floor", async () => {
    const d = await runLoad("?from=2019-12-31&to=2026-08-10");
    expect(d.from).toBe("");
    expect(dailyCountsCalls[0].filter?.from).toEqual(PRESET_90_START);
    expect(dailyCountsCalls[0].filter?.to).toBeUndefined();
  });

  it("rejects a date beyond the future ceiling", async () => {
    const d = await runLoad("?from=2026-08-01&to=2027-01-01");
    expect(d.to).toBe("");
    expect(dailyCountsCalls[0].filter?.to).toBeUndefined();
  });

  // The ceiling has to be read per request. Built as a `.max(new Date(...))`
  // it is fixed when the schema is constructed — once, at module import — so
  // a warm serverless instance carries a "tomorrow" that ages and starts
  // rejecting dates that are genuinely in range. Moving the clock forward
  // without re-importing the module is what distinguishes the two.
  it("moves its future ceiling with the clock rather than freezing it at import", async () => {
    vi.setSystemTime(new Date("2026-10-01T12:00:00Z"));

    const d = await runLoad("?from=2026-09-01&to=2026-09-30");

    expect(d.from).toBe("2026-09-01");
    expect(d.to).toBe("2026-09-30");
    expect(dailyCountsCalls[0].filter?.to).toEqual(new Date("2026-10-01T00:00:00Z"));
  });

  it("still rejects a date beyond the ceiling once the clock has moved", async () => {
    vi.setSystemTime(new Date("2026-10-01T12:00:00Z"));

    const d = await runLoad("?from=2026-09-01&to=2027-06-01");

    expect(d.to).toBe("");
  });

  // Applied, an inverted range matches no doses AND mirrors backwards into an
  // equally inverted previous window, so every panel reads zero and every
  // trend flat — a page that looks like "you took nothing" rather than like
  // bad input.
  it("declines to apply a range whose end precedes its start", async () => {
    const d = await runLoad("?from=2026-08-20&to=2026-08-01");

    expect(dailyCountsCalls[0].filter?.from).toEqual(PRESET_90_START);
    expect(dailyCountsCalls[0].filter?.to).toBeUndefined();
    expect(d.range).toBeNull();
    // Echoed, so the date inputs keep what was typed — the same treatment a
    // lone valid `from` gets.
    expect(d.from).toBe("2026-08-20");
    expect(d.to).toBe("2026-08-01");
  });

  it("falls back to the period window when the range is inverted", async () => {
    await runLoad("?from=2026-08-20&to=2026-08-01&period=30");

    const prev = dailyCountsCalls[1].filter;
    expect(prev?.from).toEqual(new Date("2026-06-22T00:00:00Z"));
    expect(prev?.to).toEqual(new Date("2026-07-22T00:00:00Z"));
  });

  it("still applies a range whose start and end are the same day", async () => {
    const d = await runLoad("?from=2026-08-10&to=2026-08-10");

    expect(dailyCountsCalls[0].filter?.from).toEqual(new Date("2026-08-10T00:00:00Z"));
    expect(dailyCountsCalls[0].filter?.to).toEqual(new Date("2026-08-11T00:00:00Z"));
    expect(d.to).toBe("2026-08-10");
  });
});

describe("analytics load: previous-period window", () => {
  it("derives the default previous window as the period immediately before this one", async () => {
    await runLoad("?period=30");
    // NOW is 12:00 on 21 August, so the current window starts at midnight on
    // 22 July. The previous window ends there, exclusively, and names the 30
    // civil days before it. It used to end at `now - 30d` (12:00 on 22 July),
    // half a day inside the current window.
    const prev = dailyCountsCalls[1].filter;
    expect(prev?.from).toEqual(new Date("2026-06-22T00:00:00Z"));
    expect(prev?.to).toEqual(new Date("2026-07-22T00:00:00Z"));
  });

  it("mirrors a custom range backwards by its own span", async () => {
    await runLoad("?from=2026-08-01&to=2026-08-11");
    // 1–11 August names eleven days, so the previous window is the eleven
    // before it, 21–31 July, ending exclusively where the current one starts.
    const prev = medStatsCalls[1].filter;
    expect(prev?.from).toEqual(new Date("2026-07-21T00:00:00Z"));
    expect(prev?.to).toEqual(new Date("2026-08-01T00:00:00Z"));
    expect(medStatsCalls[0].filter?.from).toEqual(prev?.to);
  });
});

describe("analytics load: medication filter", () => {
  it("passes an owned medication id to every query and echoes the selection", async () => {
    const d = await runLoad("?med=med-a");
    expect(dailyCountsCalls[0].filter?.medicationIds).toEqual(["med-a"]);
    expect(dailyCountsCalls[1].filter?.medicationIds).toEqual(["med-a"]);
    expect(hourlyCalls[0].filter?.medicationIds).toEqual(["med-a"]);
    expect(d.selectedMedIds).toEqual(["med-a"]);
  });

  it("treats an unowned medication id as no filter at all", async () => {
    const d = await runLoad("?med=med-someone-elses");
    expect(dailyCountsCalls[0].filter?.medicationIds).toBeUndefined();
    expect(d.selectedMedIds).toEqual([]);
  });

  it("returns the medication options for the filter control", async () => {
    const d = await runLoad();
    expect(d.medications.map((m) => m.id)).toEqual(["med-a", "med-b"]);
  });
});

describe("analytics load: scheduledHours", () => {
  it("collects the hour of every fixed-time slot, deduplicated and sorted", async () => {
    data.schedulesByMed = new Map([
      [
        "med-a",
        [
          { medicationId: "med-a", scheduleKind: "fixed_time", timeOfDay: "21:00" },
          { medicationId: "med-a", scheduleKind: "fixed_time", timeOfDay: "08:30" },
        ],
      ],
      ["med-b", [{ medicationId: "med-b", scheduleKind: "fixed_time", timeOfDay: "08:00" }]],
    ]);
    const d = await runLoad();
    expect(d.scheduledHours).toEqual([8, 21]);
  });

  // The interval row carries a timeOfDay on purpose. With it left null the
  // scheduleKind check is unfalsifiable — deleting the guard still yields
  // [9], because every non-fixed_time row is caught by the downstream
  // timeOfDay check instead. Only a row that passes that second gate can
  // witness the first one.
  it("ignores interval and prn rows, and fixed-time rows with no time", async () => {
    data.schedulesByMed = new Map([
      [
        "med-a",
        [
          { medicationId: "med-a", scheduleKind: "interval", timeOfDay: "03:00" },
          { medicationId: "med-a", scheduleKind: "prn", timeOfDay: "05:00" },
          { medicationId: "med-a", scheduleKind: "fixed_time", timeOfDay: null },
          { medicationId: "med-a", scheduleKind: "fixed_time", timeOfDay: "09:00" },
        ],
      ],
    ]);
    const d = await runLoad();
    expect(d.scheduledHours).toEqual([9]);
  });

  it("restricts the hours to the selected medications", async () => {
    data.schedulesByMed = new Map([
      ["med-a", [{ medicationId: "med-a", scheduleKind: "fixed_time", timeOfDay: "07:00" }]],
      ["med-b", [{ medicationId: "med-b", scheduleKind: "fixed_time", timeOfDay: "19:00" }]],
    ]);
    const d = await runLoad("?med=med-a");
    expect(d.scheduledHours).toEqual([7]);
  });

  // Unlike the expected-doses denominator, which clamps on `archivedAt`
  // because it is answering a question about the past, this highlight says
  // "here is what your schedule looks like" — a question about now. So it
  // reads the current flag, and an archived medication's dose times stop
  // being highlighted the moment it is archived.
  it("drops the hours of an archived medication", async () => {
    data.medicationOptions = [
      { id: "med-a", name: "A", colour: "#111111", isArchived: false },
      { id: "med-b", name: "B", colour: "#222222", isArchived: true },
    ];
    data.schedulesByMed = new Map([
      ["med-a", [{ medicationId: "med-a", scheduleKind: "fixed_time", timeOfDay: "07:00" }]],
      ["med-b", [{ medicationId: "med-b", scheduleKind: "fixed_time", timeOfDay: "19:00" }]],
    ]);
    const d = await runLoad();
    expect(d.scheduledHours).toEqual([7]);
  });

  it("keeps an hour that an active medication shares with an archived one", async () => {
    data.medicationOptions = [
      { id: "med-a", name: "A", colour: "#111111", isArchived: false },
      { id: "med-b", name: "B", colour: "#222222", isArchived: true },
    ];
    data.schedulesByMed = new Map([
      ["med-a", [{ medicationId: "med-a", scheduleKind: "fixed_time", timeOfDay: "19:00" }]],
      ["med-b", [{ medicationId: "med-b", scheduleKind: "fixed_time", timeOfDay: "19:00" }]],
    ]);
    const d = await runLoad();
    expect(d.scheduledHours).toEqual([19]);
  });
});

describe("analytics load: refill input to insights", () => {
  it("counts warning as well as critical refills", async () => {
    data.refills = [
      { medicationId: "med-a", severity: "critical" },
      { medicationId: "med-b", severity: "warning" },
    ];
    await runLoad();
    expect(insightInputs[0].refillCriticalCount).toBe(2);
  });

  it("ignores refills that are only on the watch list", async () => {
    data.refills = [
      { medicationId: "med-a", severity: "watch" },
      { medicationId: "med-b", severity: "critical" },
    ];
    await runLoad();
    expect(insightInputs[0].refillCriticalCount).toBe(1);
  });

  it("counts only the selected medications' refills", async () => {
    data.refills = [
      { medicationId: "med-a", severity: "critical" },
      { medicationId: "med-b", severity: "critical" },
    ];
    await runLoad("?med=med-a");
    expect(insightInputs[0].refillCriticalCount).toBe(1);
  });
});

describe("analytics load: aggregates", () => {
  it("sums the daily counts of both windows into the dose trend", async () => {
    data.dailyCounts = [
      { date: "2026-08-21", count: 7 },
      { date: "2026-08-20", count: 5 },
    ];
    data.prevDailyCounts = [{ date: "2026-07-21", count: 10 }];
    const d = await runLoad();
    expect(d.totalDoses).toBe(12);
    expect(insightInputs[0].prevTotalDoses).toBe(10);
    expect(d.trends.doses).toEqual({ direction: "up", percent: 20 });
  });

  it("averages adherence across medications, rounded to a whole percent", async () => {
    data.medStats = [
      { medicationId: "med-a", medicationName: "A", adherence: 90, expectedTotal: 30 },
      { medicationId: "med-b", medicationName: "B", adherence: 81, expectedTotal: 30 },
    ];
    data.prevMedStats = [
      { medicationId: "med-a", medicationName: "A", adherence: 80, expectedTotal: 30 },
    ];
    const d = await runLoad();
    expect(d.avgAdherence).toBe(86);
    expect(insightInputs[0].prevAvgAdherence).toBe(80);
    expect(d.trends.adherence).toEqual({ direction: "up", percent: 8 });
  });

  it("reports zero adherence rather than NaN when no medication has stats", async () => {
    const d = await runLoad();
    expect(d.avgAdherence).toBe(0);
    expect(d.totalDoses).toBe(0);
  });
});

describe("analytics load: per-medication trends", () => {
  it("pairs each medication with its own previous-window adherence", async () => {
    data.medStats = [
      { medicationId: "med-a", medicationName: "A", adherence: 90, expectedTotal: 30 },
    ];
    data.prevMedStats = [
      { medicationId: "med-b", medicationName: "B", adherence: 1, expectedTotal: 30 },
      { medicationId: "med-a", medicationName: "A", adherence: 60, expectedTotal: 30 },
    ];
    const d = await runLoad();
    expect(d.trends.perMedication).toEqual([
      { medicationId: "med-a", trend: { direction: "up", percent: 50 } },
    ]);
  });

  // Was: compared against a fabricated 0, so every medication you had just
  // started rendered "up 100%" — an improvement over a period in which it
  // did not exist.
  it("makes no comparison at all for a medication absent from the previous window", async () => {
    data.medStats = [
      { medicationId: "med-b", medicationName: "B", adherence: 81, expectedTotal: 30 },
    ];
    const d = await runLoad();
    expect(d.trends.perMedication).toEqual([]);
  });

  it("still reports a genuine drop to zero, which is not the same as no data", async () => {
    data.medStats = [
      { medicationId: "med-a", medicationName: "A", adherence: 0, expectedTotal: 30 },
    ];
    data.prevMedStats = [
      { medicationId: "med-a", medicationName: "A", adherence: 80, expectedTotal: 30 },
    ];
    const d = await runLoad();
    expect(d.trends.perMedication).toEqual([
      { medicationId: "med-a", trend: { direction: "down", percent: 100 } },
    ]);
  });
});

describe("analytics load: insight inputs", () => {
  it("totals the side-effect frequencies and names the most common one", async () => {
    data.sideEffects = {
      frequency: [
        { name: "nausea", count: 4 },
        { name: "drowsiness", count: 2 },
      ],
    };
    await runLoad();
    expect(insightInputs[0].sideEffectsCount).toBe(6);
    expect(insightInputs[0].topSideEffect).toBe("nausea");
  });

  it("reports no top side effect when none were recorded", async () => {
    await runLoad();
    expect(insightInputs[0].sideEffectsCount).toBe(0);
    expect(insightInputs[0].topSideEffect).toBeNull();
  });

  it("derives the streak from the current window's dose dates", async () => {
    data.dailyCounts = [
      { date: "2026-08-21", count: 1 },
      { date: "2026-08-20", count: 1 },
      { date: "2026-08-19", count: 1 },
    ];
    const d = await runLoad();
    expect(d.streak).toBe(3);
    expect(insightInputs[0].streak).toBe(3);
  });
});

describe("analytics load: detail queries", () => {
  // Each case names a window whose two halves differ, a medication filter and
  // a zone that is not UTC, then checks every detail query against all three.
  // The zones are chosen so the windows straddle a DST change: a load that
  // built either window from fixed 24-hour days, or in UTC, lands on a
  // different instant.
  type Case = {
    name: string;
    timezone: string;
    now: string;
    query: string;
    current: { from: Date; to: Date | undefined };
    previous: { from: Date; to: Date };
  };
  const cases: Case[] = [
    {
      // Auckland went from +12 to +13 at 02:00 on 27 September 2026. The
      // custom range 28-30 September is in NZDT; the three days before it,
      // 25-27 September, start in NZST and are 71 hours long.
      name: "a custom range in Pacific/Auckland, just after spring-forward",
      timezone: "Pacific/Auckland",
      now: "2026-10-01T00:30:00Z",
      query: "?from=2026-09-28&to=2026-09-30&med=med-a",
      current: {
        from: new Date("2026-09-27T11:00:00Z"),
        to: new Date("2026-09-30T11:00:00Z"),
      },
      previous: {
        from: new Date("2026-09-24T12:00:00Z"),
        to: new Date("2026-09-27T11:00:00Z"),
      },
    },
    {
      // New York went from -4 to -5 at 02:00 on 1 November 2026. "Now" is
      // noon EST on 4 November, so the 7-day preset starts at midnight EDT
      // on 28 October and the previous seven days are all in EDT.
      name: "a 7-day preset in America/New_York, across fall-back",
      timezone: "America/New_York",
      now: "2026-11-04T17:00:00Z",
      query: "?period=7&med=med-a",
      current: { from: new Date("2026-10-28T04:00:00Z"), to: undefined },
      previous: {
        from: new Date("2026-10-21T04:00:00Z"),
        to: new Date("2026-10-28T04:00:00Z"),
      },
    },
  ];

  for (const c of cases) {
    describe(c.name, () => {
      async function run() {
        vi.setSystemTime(new Date(c.now));
        await runLoad(c.query, 90, c.timezone);
      }
      const currentFilter = { ...c.current, medicationIds: ["med-a"] };
      const previousFilter = { ...c.previous, medicationIds: ["med-a"] };
      // `toEqual` treats a missing key and an undefined one alike, so the
      // preset's absent `to` is pinned separately.
      function expectWindow(filter: AnalyticsFilter | undefined, expected: typeof currentFilter) {
        expect(filter?.from).toEqual(expected.from);
        expect(filter?.to).toEqual(expected.to);
        expect(filter?.medicationIds).toEqual(expected.medicationIds);
      }

      it("reads the current window's dose events first and the previous window's second", async () => {
        await run();
        expect(doseEventsCalls).toHaveLength(2);
        expectWindow(doseEventsCalls[0].filter, currentFilter);
        expectWindow(doseEventsCalls[1].filter, previousFilter);
        for (const call of doseEventsCalls) {
          expect(call.userId).toBe("u1");
          expect(call.timezone).toBe(c.timezone);
          expect(call.days).toBe(c.query.includes("period=7") ? 7 : 90);
        }
      });

      it("reads inventory events for the current window, in the account's zone", async () => {
        await run();
        expect(inventoryEventsCalls).toHaveLength(1);
        expectWindow(inventoryEventsCalls[0].filter, currentFilter);
        expect(inventoryEventsCalls[0].userId).toBe("u1");
        expect(inventoryEventsCalls[0].timezone).toBe(c.timezone);
      });

      it("reads medication facts for the selected medications only", async () => {
        await run();
        expect(medicationFactsCalls).toHaveLength(1);
        expect(medicationFactsCalls[0].userId).toBe("u1");
        expectWindow(medicationFactsCalls[0].filter, currentFilter);
      });

      it("reads the every-medication stats for the current window, in the account's zone", async () => {
        await run();
        expect(allMedStatsCalls).toHaveLength(1);
        expectWindow(allMedStatsCalls[0].filter, currentFilter);
        expect(allMedStatsCalls[0].userId).toBe("u1");
        expect(allMedStatsCalls[0].timezone).toBe(c.timezone);
      });

      it("gives the headline queries the same two windows and zone", async () => {
        await run();
        expectWindow(dailyCountsCalls[0].filter, currentFilter);
        expectWindow(dailyCountsCalls[1].filter, previousFilter);
        expectWindow(medStatsCalls[0].filter, currentFilter);
        expectWindow(medStatsCalls[1].filter, previousFilter);
        for (const call of [...dailyCountsCalls, ...medStatsCalls, ...hourlyCalls]) {
          expect(call.timezone).toBe(c.timezone);
        }
      });
    });
  }

  it("passes no medication filter to the detail queries when none is selected", async () => {
    await runLoad("?period=7");
    for (const call of [
      ...doseEventsCalls,
      ...inventoryEventsCalls,
      ...medicationFactsCalls,
      ...allMedStatsCalls,
    ]) {
      expect(call.filter?.medicationIds).toBeUndefined();
    }
  });
});
