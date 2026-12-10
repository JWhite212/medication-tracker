import {
  getDailyDoseCounts,
  getPerMedicationStats,
  getHourlyDistribution,
  getDayOfWeekDistribution,
  getSideEffectStats,
  getDailyAdherenceSeries,
  getDoseStatusBreakdown,
  getScheduleVariance,
  resolveMedicationFilter,
  analyticsWindow,
} from "$lib/server/analytics";
import {
  getDoseEvents,
  getInventoryEvents,
  getMedicationFacts,
} from "$lib/server/analytics/events";
import { getSchedulesForUser } from "$lib/server/schedules";
import { getRefillForecast } from "$lib/server/inventory";
import { getMedicationOptions } from "$lib/server/medications";
import { composeAnalyticsPageData, resolveAnalyticsQuery } from "$lib/server/analytics/page-data";
import type { AnalyticsFilter } from "$lib/server/analytics";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, parent, url }) => {
  const userId = locals.user!.id;
  const timezone = locals.user!.timezone;
  const { preferences } = await parent();

  const { period, customRange, windowStart, asOf, todayKey, previousRange, fromParam, toParam } =
    resolveAnalyticsQuery(url.searchParams, preferences.heatmapPeriod, timezone);

  const medicationOptions = await getMedicationOptions(userId);
  const medicationIds = resolveMedicationFilter(
    url.searchParams.getAll("med"),
    medicationOptions.map((m) => m.id),
  );
  // Every query gets the window's start from the ONE resolution above. For a
  // preset that is `from` with no `to`, which `analyticsWindow` reads as "from
  // then on"; left to themselves the queries each recompute the preset start
  // from their own clock. Whether the window is CUSTOM is `customRange`'s to
  // say, never this filter's: it has a `from` either way. `asOf` is the same
  // idea for the window's far end: the stats and the series stop at "today",
  // and they must all mean the today this request resolved.
  const analyticsFilter: AnalyticsFilter = customRange
    ? { ...customRange, medicationIds, asOf }
    : { from: windowStart, medicationIds, asOf };

  // The previous window gets the same clock. It usually ended long ago, but
  // a range of just tomorrow has today as its previous period, and whether
  // today is finished must be one answer for the whole page.
  const previousFilter: AnalyticsFilter = { ...previousRange, medicationIds, asOf };

  const [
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
    allMedStats,
    doseEvents,
    prevDoseEvents,
    inventoryEvents,
    medicationFacts,
  ] = await Promise.all([
    getDailyDoseCounts(userId, period, timezone, analyticsFilter),
    getPerMedicationStats(userId, period, timezone, analyticsFilter),
    getHourlyDistribution(userId, period, timezone, analyticsFilter),
    getDayOfWeekDistribution(userId, period, timezone, analyticsFilter),
    getSideEffectStats(userId, period, timezone, analyticsFilter),
    getDailyAdherenceSeries(userId, period, timezone, analyticsFilter),
    getDoseStatusBreakdown(userId, period, timezone, analyticsFilter),
    getScheduleVariance(userId, period, timezone, analyticsFilter),
    getSchedulesForUser(userId),
    getDailyDoseCounts(userId, period, timezone, previousFilter),
    getPerMedicationStats(userId, period, timezone, previousFilter),
    getPerMedicationStats(userId, period, timezone, analyticsFilter, { includeAsNeeded: true }),
    getDoseEvents(userId, period, timezone, analyticsFilter),
    getDoseEvents(userId, period, timezone, previousFilter),
    getInventoryEvents(userId, period, timezone, analyticsFilter),
    getMedicationFacts(userId, analyticsFilter),
  ]);

  const refillForecast = await getRefillForecast(userId);

  return composeAnalyticsPageData({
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
    allMedStats,
    doseEvents,
    prevDoseEvents,
    inventoryEvents,
    medicationFacts,
    window: analyticsWindow(period, timezone, analyticsFilter),
    todayKey,
  });
};
