import type {
  AnalyticsCompositionInputs,
  composeAnalyticsPageData,
} from "$lib/server/analytics/page-data";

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
  hasPrevious: false,
  runs: { totalDays: 0, activeDays: 0, longestStreak: null, longestBreak: null },
  weekdayAdherence: Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    adherence: null,
    days: 0,
  })),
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
