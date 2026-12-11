import type {
  AnalyticsCompositionInputs,
  composeAnalyticsPageData,
} from "$lib/server/analytics/page-data";
import type { DailyAdherencePoint } from "$lib/server/analytics";

/**
 * One day of `getDailyAdherenceSeries`, built the way the query builds it:
 * the rounded display fields derived from the exact pair, and every
 * medication day-attributable unless `attributable` says otherwise.
 */
export function seriesDay(
  date: string,
  expected: number,
  credited: number,
  over: Partial<
    Pick<DailyAdherencePoint, "doseCount" | "attributable" | "finished" | "omitsSparse">
  > = {},
): DailyAdherencePoint {
  const point = {
    credited,
    expectedExact: expected,
    attributable: over.attributable ?? { credited, expected },
  };
  // The day's percent is the full pair's, as it is in the query.
  const scored = { credited, expected };
  return {
    date,
    doseCount: over.doseCount ?? credited,
    finished: over.finished ?? true,
    // A day whose attributable pair is not the whole pair had a sparse
    // medication in it; one running with no dose due is said outright.
    omitsSparse: over.omitsSparse ?? (over.attributable?.expected ?? expected) !== expected,
    expected: Math.round(expected * 10) / 10,
    adherence:
      scored.expected > 0
        ? Math.min(100, Math.round((scored.credited / scored.expected) * 100))
        : 0,
    ...point,
  };
}

/**
 * The detail sections' inputs and payload for a test that is about something
 * else on the analytics page: no dose rows, no ledger rows, no medications.
 *
 * `emptyDetail` is what `composeAnalyticsPageData` returns for
 * `emptyDetailInputs` over an empty day axis, and
 * `tests/unit/analytics-detail-compose.test.ts` asserts exactly that, so a
 * hand-built page fixture using it cannot drift from the composer.
 */
export const emptyDetailInputs = {
  allMedStats: [],
  doseEvents: [],
  prevDoseEvents: [],
  inventoryEvents: [],
  medicationFacts: [],
  window: { from: new Date("2026-01-01T00:00:00Z"), to: null },
  // After every day any fixture names, so no fixture day is "today".
  todayKey: "2027-06-01",
} satisfies Partial<AnalyticsCompositionInputs>;

type Detail = ReturnType<typeof composeAnalyticsPageData>["detail"];

export const emptyDetail: Detail = {
  adherenceApplies: false,
  bucketDays: 1,
  comparison: [
    { key: "doses", label: "Doses taken", unit: "count", current: 0, previous: null },
    {
      key: "adherence",
      label: "Average adherence",
      unit: "percent",
      current: null,
      previous: null,
    },
    { key: "active-days", label: "Days with a dose", unit: "count", current: 0, previous: null },
    { key: "skipped", label: "Doses skipped", unit: "count", current: 0, previous: null },
    {
      key: "side-effects",
      label: "Side effects logged",
      unit: "count",
      current: 0,
      previous: null,
    },
  ],
  comparisonWindow: { kind: "preset", days: 30 },
  todayKey: "2027-06-01",
  hasPrevious: false,
  runs: { totalDays: 0, activeDays: 0, longestStreak: null, longestBreak: null },
  weekdayAdherence: Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    adherence: null,
    days: 0,
  })),
  weekdayAdherenceOmits: false,
  skipsByWeekday: [0, 0, 0, 0, 0, 0, 0],
  weekGrid: Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0)),
  timing: null,
  medications: [],
  asNeeded: [],
  sideEffects: {
    takenDoses: 0,
    dosesWithEffects: 0,
    bySeverity: { mild: 0, moderate: 0, severe: 0 },
    buckets: [],
  },
  stock: [],
  activity: [],
};
