import { z } from "zod";
import { buildInsights, calculateStreak, calculateTrend } from "$lib/server/analytics";
import type {
  DateRange,
  getDailyAdherenceSeries,
  getDailyDoseCounts,
  getDayOfWeekDistribution,
  getDoseStatusBreakdown,
  getHourlyDistribution,
  getPerMedicationStats,
  getScheduleVariance,
  getSideEffectStats,
} from "$lib/server/analytics";
import type { getRefillForecast } from "$lib/server/inventory";
import type { getMedicationOptions } from "$lib/server/medications";
import type { MedicationSchedule } from "$lib/server/schedules";
import { HEATMAP_PERIOD_BOUNDS } from "$lib/preferences/schema";
import { inclusiveDayCount, isoDayKey } from "$lib/utils/time";
import {
  adherenceByWeekday,
  fixedTimeTargetsByMedication,
  medicationDetails,
  planBuckets,
  recentActivity,
  sideEffectTimeline,
  skipsByWeekday,
  stockHistory,
  summariseRuns,
  timingAgainstSchedule,
  weekGrid,
  type DoseEvent,
  type InventoryEvent,
  type MedicationFact,
} from "$lib/server/analytics/detail";

/**
 * Everything the analytics page computes once its data is in hand.
 *
 * The page load is I/O: it resolves the request, fires the queries and
 * hands the results here. This module owns the arithmetic between those
 * two — which is the part worth testing, and the part that was untestable
 * while it lived inside a `load`.
 */

const VALID_PERIODS = new Set(["7", "30", "90", "365"]);

// The SAME bound `heatmapPeriod` gets at its two write doors, imported from
// the substrate rather than restated -- this used to be a third hand-written
// copy of 1-3650, one door change away from disagreeing with the doors it
// says it mirrors. A row written BEFORE the door was bounded can still hold
// anything outside the range, and heatmapPeriod has no form door of its own
// to catch it on the way back in -- the only way to fix a bad stored value
// is another /api/v1 call. Clamped here, at the one place every page load
// reads it, so a stale out-of-range value can't reach
// `new Date(now - period * 2 * 86400000)` or the per-day render loop.
//
// A door policy applied on READ, deliberately, and the narrow exception to
// the `MAX_INTERVAL_HOURS` rule: there the stored 168 predates the bound and
// must still produce a rate, so clamping on read would drop a medication out
// of forecasting. Here the stored value drives nothing but the size of a
// render loop, so clamping costs a stale row a shorter heatmap and saves the
// page. Only the preference fallback needs it: the `?period=` query param
// path is already restricted to VALID_PERIODS above.
function clampHeatmapPeriod(period: number): number {
  return Math.min(Math.max(period, HEATMAP_PERIOD_BOUNDS.min), HEATMAP_PERIOD_BOUNDS.max);
}

// Bounds-check the optional from/to query params. Reject dates earlier than
// 2020-01-01 or later than tomorrow; on garbage input we fall through to
// `undefined` and the caller uses its default period window.
//
// The ceiling is a `refine` closure rather than `.max(new Date(...))` on
// purpose: `.max` takes its bound when the schema is constructed, which is
// once, at module import. A warm instance would carry a "tomorrow" that
// ages, and start rejecting dates that are genuinely in range. The closure
// is evaluated per parse instead.
const MIN_DATE = new Date("2020-01-01T00:00:00Z");
const MAX_FUTURE_MS = 86400000;
const dateParamSchema = z.coerce
  .date()
  .min(MIN_DATE)
  .refine((d) => d.getTime() <= Date.now() + MAX_FUTURE_MS)
  .optional()
  .catch(undefined);

export type AnalyticsQuery = {
  /** Window size in days, used whenever `customRange` is absent. */
  period: number;
  /** Set only when BOTH bounds parsed; one valid bound is not a range. */
  customRange: DateRange | undefined;
  /** The comparison window, always fully bounded. */
  previousRange: DateRange;
  /** The raw strings, echoed back so the date inputs keep their values. */
  fromParam: string | null;
  toParam: string | null;
};

/**
 * Turn the request's query string into the windows the analytics queries
 * need. `defaultPeriod` is the user's heatmapPeriod preference, used when
 * `?period=` is absent or outside the allowed set.
 */
export function resolveAnalyticsQuery(
  searchParams: URLSearchParams,
  defaultPeriod: number,
): AnalyticsQuery {
  const rawFrom = searchParams.get("from") ?? undefined;
  const rawTo = searchParams.get("to") ?? undefined;
  const fromDate = dateParamSchema.parse(rawFrom);
  const toDate = dateParamSchema.parse(rawTo);
  const fromParam = fromDate ? (rawFrom ?? null) : null;
  const toParam = toDate ? (rawTo ?? null) : null;
  // An inverted range is treated as unusable input, not silently honoured.
  // Applied, it matches no doses AND mirrors backwards into an equally
  // inverted previous window, so the page renders all-zero with every trend
  // flat — indistinguishable from "you took nothing". The raw strings are
  // still echoed so the date inputs keep what was typed, exactly as a lone
  // `from` is echoed without being applied.
  const customRange: DateRange | undefined =
    fromDate && toDate && fromDate.getTime() <= toDate.getTime()
      ? { from: fromDate, to: toDate }
      : undefined;

  const periodParam = searchParams.get("period");
  const period =
    periodParam && VALID_PERIODS.has(periodParam)
      ? Number(periodParam)
      : clampHeatmapPeriod(defaultPeriod);

  const now = Date.now();
  const previousRange: DateRange = customRange
    ? {
        from: new Date(
          customRange.from!.getTime() - (customRange.to!.getTime() - customRange.from!.getTime()),
        ),
        to: customRange.from!,
      }
    : {
        from: new Date(now - period * 2 * 86400000),
        to: new Date(now - period * 86400000),
      };

  return { period, customRange, previousRange, fromParam, toParam };
}

type Resolved<T extends (...args: never[]) => unknown> = Awaited<ReturnType<T>>;

/**
 * The custom From/To window as the page draws it: two civil-date keys and
 * the number of dates between them, both ends counted. `null` whenever no
 * custom range is in effect, i.e. a preset period owns the page.
 *
 * The keys are the dates the user picked. `dateParamSchema` coerces a bare
 * `YYYY-MM-DD` to UTC midnight, so reading the key back in UTC returns
 * exactly what was typed. They are KEYS (built by `isoDayKey`, never the
 * date-format preference), because the heatmap compares them against the
 * server's day keys; the page turns them into labels itself.
 *
 * What the queries do at the edges of that window is the analytics-window
 * (W1) work and deliberately not decided here: this only stops the page
 * labelling, heatmapping and toggling the preset period while the numbers
 * describe a different window.
 */
export type AnalyticsRangeView = { fromKey: string; toKey: string; days: number };

function customRangeView(customRange: DateRange | undefined): AnalyticsRangeView | null {
  if (!customRange?.from || !customRange.to) return null;
  const fromKey = isoDayKey(customRange.from, "UTC");
  const toKey = isoDayKey(customRange.to, "UTC");
  return { fromKey, toKey, days: inclusiveDayCount(fromKey, toKey) };
}

export type AnalyticsCompositionInputs = {
  timezone: string;
  period: number;
  /** `resolveAnalyticsQuery`'s range: set only when a custom window applies. */
  customRange: DateRange | undefined;
  fromParam: string | null;
  toParam: string | null;
  /** Undefined means "every medication", matching resolveMedicationFilter. */
  medicationIds: string[] | undefined;
  medicationOptions: Resolved<typeof getMedicationOptions>;
  dailyCounts: Resolved<typeof getDailyDoseCounts>;
  medStats: Resolved<typeof getPerMedicationStats>;
  hourly: Resolved<typeof getHourlyDistribution>;
  dayOfWeek: Resolved<typeof getDayOfWeekDistribution>;
  sideEffects: Resolved<typeof getSideEffectStats>;
  dailyAdherence: Resolved<typeof getDailyAdherenceSeries>;
  statusBreakdown: Resolved<typeof getDoseStatusBreakdown>;
  scheduleVariance: Resolved<typeof getScheduleVariance>;
  schedulesByMed: Map<string, MedicationSchedule[]>;
  prevDailyCounts: Resolved<typeof getDailyDoseCounts>;
  prevMedStats: Resolved<typeof getPerMedicationStats>;
  refillForecast: Resolved<typeof getRefillForecast>;
  /** `getPerMedicationStats` with `includeAsNeeded: true`: every medication. */
  allMedStats: Resolved<typeof getPerMedicationStats>;
  /** Every dose row in the window, any status (`getDoseEvents`). */
  doseEvents: DoseEvent[];
  prevDoseEvents: DoseEvent[];
  inventoryEvents: InventoryEvent[];
  medicationFacts: MedicationFact[];
  /** `analyticsWindow` for the current window: the span the queries covered. */
  window: { from: Date; to: Date | null };
};

/** One row of the period-over-period table. `null` = nothing to measure. */
export type ComparisonRow = {
  key: "doses" | "adherence" | "active-days" | "skipped" | "side-effects";
  label: string;
  unit: "count" | "percent";
  current: number | null;
  previous: number | null;
};

const countWhere = (events: readonly DoseEvent[], status: DoseEvent["status"]) =>
  events.reduce((n, e) => n + (e.status === status ? 1 : 0), 0);

const sideEffectEntries = (events: readonly DoseEvent[]) =>
  events.reduce((n, e) => n + (e.status === "taken" ? (e.sideEffects?.length ?? 0) : 0), 0);

/**
 * Everything below the status breakdown: the sections that regroup the
 * window's raw rows. Kept apart from the headline arithmetic above it so the
 * two can be read, and tested, separately.
 */
function composeDetail(
  input: AnalyticsCompositionInputs,
  headline: {
    totalDoses: number;
    prevTotalDoses: number;
    avgAdherence: number;
    prevAvgAdherence: number;
  },
) {
  const {
    timezone,
    medicationOptions,
    medStats,
    prevMedStats,
    dailyCounts,
    prevDailyCounts,
    dailyAdherence,
    schedulesByMed,
    allMedStats,
    doseEvents,
    prevDoseEvents,
    inventoryEvents,
    medicationFacts,
    window,
  } = input;

  // Whether ANY adherence figure means something. An as-needed-only account
  // expects nothing, and `averageAdherence` then returns a 0 nobody measured;
  // the page shows a dash instead of printing it.
  const adherenceApplies = medStats.some((s) => s.expectedTotal > 0);
  const prevAdherenceApplies = prevMedStats.some((s) => s.expectedTotal > 0);

  const plan = planBuckets(dailyAdherence);
  const timing = timingAgainstSchedule(
    doseEvents,
    fixedTimeTargetsByMedication(schedulesByMed),
    timezone,
  );
  const runs = summariseRuns(dailyAdherence);
  const medications = medicationDetails({
    allStats: allMedStats,
    scheduledIds: new Set(medStats.map((s) => s.medicationId)),
    archivedIds: new Set(medicationOptions.filter((m) => m.isArchived).map((m) => m.id)),
    events: doseEvents,
    plan,
    timing,
    timezone,
  });

  const prevTakenByMed = new Map<string, number>();
  for (const event of prevDoseEvents) {
    if (event.status !== "taken") continue;
    prevTakenByMed.set(event.medicationId, (prevTakenByMed.get(event.medicationId) ?? 0) + 1);
  }
  const asNeeded = medications
    .filter((m) => m.kind === "as-needed" && m.takenEvents > 0)
    .map((m) => ({
      medicationId: m.medicationId,
      medicationName: m.medicationName,
      colour: m.colour,
      takenEvents: m.takenEvents,
      takenQuantity: m.takenQuantity,
      activeDays: m.activeDays,
      // A weekly rate needs at least a week to be a rate.
      perWeek:
        runs.totalDays >= 7 ? Math.round((m.takenEvents / (runs.totalDays / 7)) * 10) / 10 : null,
      previousTaken: prevTakenByMed.get(m.medicationId) ?? 0,
      lastTakenAt: m.lastTakenAt,
      spark: m.spark,
    }));

  const sideEffects = sideEffectTimeline(doseEvents, plan, timezone);

  const hasPrevious = prevDoseEvents.length > 0 || prevAdherenceApplies;
  const previous = (value: number) => (hasPrevious ? value : null);
  const comparison: ComparisonRow[] = [
    {
      key: "doses",
      label: "Doses taken",
      unit: "count",
      current: headline.totalDoses,
      previous: previous(headline.prevTotalDoses),
    },
    {
      key: "adherence",
      label: "Average adherence",
      unit: "percent",
      current: adherenceApplies ? headline.avgAdherence : null,
      previous: prevAdherenceApplies ? headline.prevAvgAdherence : null,
    },
    {
      key: "active-days",
      label: "Days with a dose",
      unit: "count",
      current: dailyCounts.length,
      previous: previous(prevDailyCounts.length),
    },
    {
      key: "skipped",
      label: "Doses skipped",
      unit: "count",
      current: countWhere(doseEvents, "skipped"),
      previous: previous(countWhere(prevDoseEvents, "skipped")),
    },
    {
      key: "side-effects",
      label: "Side effects logged",
      unit: "count",
      current: sideEffectEntries(doseEvents),
      previous: previous(sideEffectEntries(prevDoseEvents)),
    },
  ];

  return {
    adherenceApplies,
    bucketDays: plan.size,
    comparison,
    hasPrevious,
    runs,
    weekdayAdherence: adherenceByWeekday(dailyAdherence),
    skipsByWeekday: skipsByWeekday(doseEvents, timezone),
    weekGrid: weekGrid(doseEvents, timezone),
    timing,
    medications,
    asNeeded,
    sideEffects,
    stock: stockHistory(inventoryEvents, medicationFacts),
    activity: recentActivity({
      events: doseEvents,
      inventoryEvents,
      facts: medicationFacts,
      window,
    }),
  };
}

/**
 * The headline "average adherence": the mean over medications that expected
 * at least one dose in the window. One that expected nothing (archived before
 * the window, started after it, or as-needed) has no adherence to average —
 * `calculateAdherence(x, 0)` scores it 0 — so counting it turned a perfect
 * 100% into 50%, and a medication added mid-window manufactured an upward
 * trend against a previous window it was not part of. `buildInsights` already
 * ranks on the same `expectedTotal > 0` rule. With nothing expected at all the
 * figure stays 0, as before.
 */
function averageAdherence(stats: readonly { adherence: number; expectedTotal: number }[]): number {
  const counted = stats.filter((s) => s.expectedTotal > 0);
  if (counted.length === 0) return 0;
  return Math.round(counted.reduce((a, s) => a + s.adherence, 0) / counted.length);
}

/** Build the analytics page payload from already-fetched data. */
export function composeAnalyticsPageData(input: AnalyticsCompositionInputs) {
  const {
    timezone,
    period,
    customRange,
    fromParam,
    toParam,
    medicationIds,
    medicationOptions,
    dailyCounts,
    medStats,
    hourly,
    dayOfWeek,
    sideEffects,
    dailyAdherence,
    statusBreakdown,
    scheduleVariance,
    schedulesByMed,
    prevDailyCounts,
    prevMedStats,
    refillForecast,
  } = input;

  const totalDoses = dailyCounts.reduce((a, d) => a + d.count, 0);
  const prevTotalDoses = prevDailyCounts.reduce((a, d) => a + d.count, 0);

  const avgAdherence = averageAdherence(medStats);
  const prevAvgAdherence = averageAdherence(prevMedStats);

  const detail = composeDetail(input, {
    totalDoses,
    prevTotalDoses,
    avgAdherence,
    prevAvgAdherence,
  });

  const relevantRefills = medicationIds
    ? refillForecast.filter((r) => medicationIds.includes(r.medicationId))
    : refillForecast;

  // Hours with at least one fixed_time schedule across the selected meds.
  //
  // Archived medications are excluded on the CURRENT `isArchived` flag, not
  // via `archivedAt`. This highlight answers "what does my schedule look
  // like", which is a question about now — unlike the expected-doses
  // denominator, which is historical and so clamps on the date instead.
  const archivedIds = new Set(medicationOptions.filter((m) => m.isArchived).map((m) => m.id));
  const scheduledHours = new Set<number>();
  for (const [medId, schedules] of schedulesByMed) {
    if (archivedIds.has(medId)) continue;
    if (medicationIds && !medicationIds.includes(medId)) continue;
    for (const s of schedules) {
      if (s.scheduleKind === "fixed_time" && s.timeOfDay) {
        const hour = Number(s.timeOfDay.split(":")[0]);
        if (Number.isFinite(hour)) scheduledHours.add(hour);
      }
    }
  }

  const streak = calculateStreak(
    dailyCounts.map((d) => d.date),
    timezone,
  );

  const insights = buildInsights({
    totalDoses,
    prevTotalDoses,
    avgAdherence,
    prevAvgAdherence,
    medStats: medStats.map((s) => ({
      medicationName: s.medicationName,
      adherence: s.adherence,
      expectedTotal: s.expectedTotal,
    })),
    dayOfWeek,
    hourly,
    sideEffectsCount: sideEffects.frequency.reduce((s, e) => s + e.count, 0),
    topSideEffect: sideEffects.frequency[0]?.name ?? null,
    refillCriticalCount: relevantRefills.filter(
      (r) => r.severity === "critical" || r.severity === "warning",
    ).length,
    streak,
    timing: detail.timing,
  });

  const trends = {
    doses: calculateTrend(totalDoses, prevTotalDoses),
    adherence: calculateTrend(avgAdherence, prevAvgAdherence),
    // A medication with no previous-window stat gets no entry at all, rather
    // than being compared against a fabricated 0 — which read as "improved
    // 100%" on every medication you had just started. AdherenceChart looks
    // its trend up by id and renders nothing when there isn't one, so an
    // absent entry is "no comparison available", which is the truth.
    perMedication: medStats.flatMap((stat) => {
      const prev = prevMedStats.find((p) => p.medicationId === stat.medicationId);
      if (!prev) return [];
      return [
        {
          medicationId: stat.medicationId,
          trend: calculateTrend(stat.adherence, prev.adherence),
        },
      ];
    }),
  };

  return {
    dailyCounts,
    medStats,
    hourly,
    dayOfWeek,
    sideEffects,
    dailyAdherence,
    statusBreakdown,
    scheduleVariance,
    scheduledHours: [...scheduledHours].sort((a, b) => a - b),
    insights,
    streak,
    period,
    range: customRangeView(customRange),
    totalDoses,
    avgAdherence,
    trends,
    from: fromParam ?? "",
    to: toParam ?? "",
    medications: medicationOptions,
    selectedMedIds: medicationIds ?? [],
    detail,
  };
}
