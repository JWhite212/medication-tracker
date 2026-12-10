import {
  buildInsights,
  calculateStreak,
  calculateTrend,
  presetWindowStart,
} from "$lib/server/analytics";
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
import {
  inclusiveDayCount,
  isCalendarDayKey,
  isoDayKey,
  parseDayRangeParam,
  shiftDayKey,
  wallClockToInstant,
} from "$lib/utils/time";
import { isSupportedTimezone } from "$lib/utils/timezones";
import {
  adherenceByWeekday,
  weekdayAdherenceOmits,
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

// The optional from/to query params are civil DAY KEYS in the user's zone,
// which is what the page's date inputs send. Anything else, and any day
// before 2020-01-01 or after tomorrow, is unusable input: the caller falls
// back to its preset window. The bounds are compared as keys against today's
// key in the user's zone, per request, so "tomorrow" neither ages on a warm
// instance nor depends on where UTC midnight falls.
const MIN_DAY_KEY = "2020-01-01";

function dayKeyParam(raw: string | null, todayKey: string): string | null {
  if (!raw || !isCalendarDayKey(raw)) return null;
  if (raw < MIN_DAY_KEY || raw > shiftDayKey(todayKey, 1)) return null;
  return raw;
}

export type AnalyticsQuery = {
  /** Window size in days, used whenever `customRange` is absent. */
  period: number;
  /**
   * Set only when BOTH bounds parsed. `from` is local midnight of the first
   * day and `to` is the EXCLUSIVE start of the day after the last one.
   */
  customRange: DateRange | undefined;
  /**
   * The first instant of the current window, custom or preset: local midnight
   * of its first civil day. Resolved ONCE, from this request's `now`, and
   * handed to every query as `filter.from`, so no query works the preset
   * boundary out again from a later clock. They each used to, and a load that
   * straddled local midnight ran some queries over a window starting a day
   * later than the others.
   */
  windowStart: Date;
  /**
   * That `now` itself. The load puts it on the current window's filter as
   * `asOf`, so every query that stops at "today" stops at the same today.
   */
  asOf: Date;
  /** Today's civil day key in the account's zone, from the same `now`. */
  todayKey: string;
  /**
   * The comparison window, always fully bounded. It ends, exclusively, on
   * the instant the current window starts, so no dose can be counted in both
   * periods.
   *
   * The two are NOT the same length for a preset. The current window is the
   * `period` full civil days before today PLUS today so far; the previous
   * one is the `period` full days before that. A custom range is compared
   * with the same number of civil days before it.
   */
  previousRange: DateRange;
  /** The raw strings, echoed back so the date inputs keep their values. */
  fromParam: string | null;
  toParam: string | null;
};

/**
 * Turn the request's query string into the windows the analytics queries
 * need. `defaultPeriod` is the user's heatmapPeriod preference, used when
 * `?period=` is absent or outside the allowed set.
 *
 * Both windows are civil days in `timezone`, built with `parseDayRangeParam`
 * and day-key arithmetic. They used to be UTC midnights compared inclusively:
 * `to=2026-04-15` admitted only a dose at 00:00Z on the 15th, `from` began
 * at UTC midnight instead of the user's own, and the previous window shared
 * its last instant (custom) or its whole last day (preset) with the current
 * one.
 */
export function resolveAnalyticsQuery(
  searchParams: URLSearchParams,
  defaultPeriod: number,
  timezone: string,
  now: Date = new Date(),
): AnalyticsQuery {
  const tz = isSupportedTimezone(timezone) ? timezone : "UTC";
  const todayKey = isoDayKey(now, tz);
  const fromParam = dayKeyParam(searchParams.get("from"), todayKey);
  const toParam = dayKeyParam(searchParams.get("to"), todayKey);
  // An inverted range is treated as unusable input, not silently honoured.
  // Applied, it matches no doses AND mirrors backwards into an equally
  // inverted previous window, so the page renders all-zero with every trend
  // flat — indistinguishable from "you took nothing". The raw strings are
  // still echoed so the date inputs keep what was typed, exactly as a lone
  // `from` is echoed without being applied.
  const from = fromParam ? parseDayRangeParam(fromParam, tz, "start") : null;
  const to = toParam ? parseDayRangeParam(toParam, tz, "end") : null;
  const customRange: DateRange | undefined =
    fromParam && toParam && from && to && fromParam <= toParam ? { from, to } : undefined;

  const periodParam = searchParams.get("period");
  const period =
    periodParam && VALID_PERIODS.has(periodParam)
      ? Number(periodParam)
      : clampHeatmapPeriod(defaultPeriod);

  // One boundary: the current window's first instant is the previous
  // window's exclusive end. The previous start is the same number of civil
  // days further back, counted in day keys, so a DST transition inside
  // either window moves neither edge off a local midnight.
  const boundary = customRange ? from! : presetWindowStart(period, tz, now);
  const previousDays = customRange ? inclusiveDayCount(fromParam!, toParam!) : period;
  const previousRange: DateRange = {
    from: wallClockToInstant(shiftDayKey(isoDayKey(boundary, tz), -previousDays), "00:00", tz),
    to: boundary,
  };

  return {
    period,
    customRange,
    windowStart: boundary,
    asOf: now,
    todayKey,
    previousRange,
    fromParam,
    toParam,
  };
}

type Resolved<T extends (...args: never[]) => unknown> = Awaited<ReturnType<T>>;

/**
 * The custom From/To window as the page draws it: two civil-date keys and
 * the number of dates between them, both ends counted. `null` whenever no
 * custom range is in effect, i.e. a preset period owns the page.
 *
 * The keys are the dates the user picked, read back in the user's zone:
 * `from` is that zone's midnight on the first day, and `to` is exclusive, so
 * the last day is the one holding the instant before it. They are KEYS
 * (built by `isoDayKey`, never the date-format preference), because the
 * heatmap compares them against the server's day keys; the page turns them
 * into labels itself.
 */
export type AnalyticsRangeView = { fromKey: string; toKey: string; days: number };

function customRangeView(
  customRange: DateRange | undefined,
  timezone: string,
): AnalyticsRangeView | null {
  if (!customRange?.from || !customRange.to) return null;
  const tz = isSupportedTimezone(timezone) ? timezone : "UTC";
  const fromKey = isoDayKey(customRange.from, tz);
  const toKey = isoDayKey(new Date(customRange.to.getTime() - 1), tz);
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
  /** `resolveAnalyticsQuery`'s `todayKey`: the account's civil day right now. */
  todayKey: string;
};

/**
 * What the two compared periods ARE, for the comparison card's caption.
 *
 * A preset and a custom range are compared differently and the card has to
 * say which: under a preset the current period is `days` full civil days
 * plus today so far, against the `days` full days before it; a custom range
 * is compared with the same number of civil days before it.
 */
export type ComparisonWindow = { kind: "preset" | "custom"; days: number };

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
    period,
    customRange,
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
    todayKey,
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

  const custom = customRangeView(customRange, timezone);
  const comparisonWindow: ComparisonWindow = custom
    ? { kind: "custom", days: custom.days }
    : { kind: "preset", days: period };

  return {
    adherenceApplies,
    bucketDays: plan.size,
    comparison,
    comparisonWindow,
    // The account's civil day, so a label can tell this year from another.
    todayKey,
    hasPrevious,
    runs,
    weekdayAdherence: adherenceByWeekday(dailyAdherence, todayKey),
    // True when a medication taken less often than daily was expecting doses
    // in the window and the weekday figures left it out; the card says so.
    weekdayAdherenceOmits: weekdayAdherenceOmits(dailyAdherence, todayKey),
    skipsByWeekday: skipsByWeekday(doseEvents, timezone),
    weekGrid: weekGrid(doseEvents, timezone),
    timing,
    medications,
    asNeeded,
    sideEffects,
    stock: stockHistory(inventoryEvents, medicationFacts, window.from),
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
    range: customRangeView(customRange, timezone),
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
