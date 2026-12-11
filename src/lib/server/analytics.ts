import { eq, and, gte, lt, sql, desc, inArray } from "drizzle-orm";
import { isSupportedTimezone } from "$lib/utils/timezones";
import { db } from "$lib/server/db";
import { doseLogs, medications } from "$lib/server/db/schema";
import {
  dayOfWeekForDayKey,
  isoDayKey,
  isoDayKeyFormatter,
  inclusiveDayCount,
  shiftDayKey,
  wallClockToInstant,
} from "$lib/utils/time";
import { getSchedulesForUser } from "$lib/server/schedules";
import type { MedicationSchedule } from "$lib/server/schedules";
import type { DoseLogStatus } from "$lib/server/db/schema";
import { clampEffectiveDays, isActiveOn, lifecycleEnd } from "$lib/server/analytics/lifecycle";
import {
  calculateAdherence,
  calculateOveruse,
  foldDoseStatusBreakdown,
} from "$lib/server/analytics/status-breakdown";
import { intervalDosesPerDay, parseIntervalHours } from "$lib/utils/schedule-rate";
import { creditSparseDays, type SparseDayCredit } from "$lib/server/analytics/sparse-credit";
import { REORDER_SOON } from "$lib/utils/dashboard-copy";
import {
  fixedTimeTargetsByMedication,
  ON_TIME_MINUTES,
  signedOffsetMinutes,
} from "$lib/server/analytics/detail";

/**
 * Expected doses per day for one medication — the single owner of that
 * quantity. Schedule rows win; failing those, the deprecated legacy column
 * applies **only** to a medication actually marked `scheduled`.
 *
 * That gate is load-bearing. Without it a PRN medication carrying a stale
 * legacy interval is handed a fabricated denominator, and it is why the
 * per-medication stats and the daily adherence series used to disagree:
 * one gated on scheduleType, the other read the column unconditionally.
 */
export function expectedPerDayFor(
  schedules: MedicationSchedule[] | undefined,
  scheduleType: string,
  legacyIntervalHours: number | string | null,
): number {
  return expectedRate(schedules, scheduleType, legacyIntervalHours, weekShare);
}

/**
 * Expected doses on ONE civil day, for the daily series. The same owner as
 * `expectedPerDayFor`, with the same guards (both go through `expectedRate`),
 * differing in one term only: a fixed-time row counts 1 on a weekday it is
 * set for and 0 on any other, where the average rate spreads it as a share of
 * the week. An interval row has no weekday and stays `24 / hours` every day.
 *
 * `dayOfWeek` comes from `dayOfWeekForDayKey(dateKey)`, the day KEY, never an
 * instant. Spreading the share over every day drew a Monday-only medication
 * as expecting a seventh of a dose on Tuesday, which no dose could meet.
 */
export function expectedOnDayFor(
  schedules: MedicationSchedule[] | undefined,
  scheduleType: string,
  legacyIntervalHours: number | string | null,
  dayOfWeek: number,
): number {
  return expectedRate(schedules, scheduleType, legacyIntervalHours, (days) =>
    days.includes(dayOfWeek) ? 1 : 0,
  );
}

/**
 * The part of a medication's rate that is the same every day: interval rows
 * and fixed-time rows that name no weekday. A weekday-restricted fixed-time
 * row is left out, because over a window it is not a rate at all: it is a
 * COUNT of the days it names (`expectedOnWeekdaysFor`).
 */
export function expectedUniformPerDayFor(
  schedules: MedicationSchedule[] | undefined,
  scheduleType: string,
  legacyIntervalHours: number | string | null,
): number {
  return expectedRate(schedules, scheduleType, legacyIntervalHours, () => 0);
}

/**
 * Doses a medication's weekday-restricted fixed-time rows expect on one civil
 * day: the other half of `expectedUniformPerDayFor`, so the two always sum to
 * `expectedOnDayFor`. The legacy column has no weekdays and contributes 0.
 */
export function expectedOnWeekdaysFor(
  schedules: MedicationSchedule[] | undefined,
  dayOfWeek: number,
): number {
  let doses = 0;
  for (const s of schedules ?? []) {
    if (s.scheduleKind !== "fixed_time" || !s.timeOfDay) continue;
    if (namesWeekdays(s.daysOfWeek) && s.daysOfWeek.includes(dayOfWeek)) doses += 1;
  }
  return doses;
}

/**
 * Sum expected doses per day across a medication's schedule rows.
 * - interval rows contribute 24 / intervalHours
 * - fixed_time rows contribute 1, scaled down if daysOfWeek restricts
 *   the schedule to specific weekdays
 * - prn rows contribute 0
 */
export function expectedPerDayForSchedules(schedules: MedicationSchedule[]): number {
  return expectedForSchedules(schedules, weekShare);
}

/**
 * Does a fixed-time row run on SOME weekdays only? Null, empty and a list of
 * all seven all mean every day, and all three are stored (`schedules.ts`
 * keeps whichever it was given). A full list treated as "named" went down the
 * per-day count while null went down the rate, and the two charge a
 * medication that started or stopped mid-day differently: the same schedule
 * expected one dose or two by how its days were written.
 */
function namesWeekdays(daysOfWeek: number[] | null | undefined): daysOfWeek is number[] {
  if (!daysOfWeek || daysOfWeek.length === 0) return false;
  return new Set(daysOfWeek.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)).size < 7;
}

/** A fixed-time row restricted to some weekdays, as an average over the week. */
const weekShare = (daysOfWeek: number[]) => daysOfWeek.length / 7;

/**
 * The one body behind both rates. `restricted` weighs a fixed-time row that
 * names specific weekdays; a row naming none runs every day and weighs 1.
 */
function expectedRate(
  schedules: MedicationSchedule[] | undefined,
  scheduleType: string,
  legacyIntervalHours: number | string | null,
  restricted: (daysOfWeek: number[]) => number,
): number {
  if (schedules && schedules.length > 0) return expectedForSchedules(schedules, restricted);
  if (scheduleType !== "scheduled") return 0;
  return intervalDosesPerDay(legacyIntervalHours);
}

function expectedForSchedules(
  schedules: MedicationSchedule[],
  restricted: (daysOfWeek: number[]) => number,
): number {
  let perDay = 0;
  for (const s of schedules) {
    if (s.scheduleKind === "prn") continue;
    if (s.scheduleKind === "interval") {
      perDay += intervalDosesPerDay(s.intervalHours);
    } else if (s.scheduleKind === "fixed_time" && s.timeOfDay) {
      perDay += namesWeekdays(s.daysOfWeek) ? restricted(s.daysOfWeek) : 1;
    }
  }
  return perDay;
}

/**
 * Can this medication's expected doses be pinned to particular civil days?
 * Not when it runs on an interval longer than a day: a dose every 48 or 168
 * hours belongs to no weekday, and the series can only spread it (half a dose
 * a day, a seventh). The weekday chart leaves such a medication out rather
 * than score six weekdays in seven as missed. Reads the same sources in the
 * same order as `expectedRate`: schedule rows first, the legacy column only
 * for a medication marked `scheduled`.
 */
export function isDayAttributable(
  schedules: MedicationSchedule[] | undefined,
  scheduleType: string,
  legacyIntervalHours: number | string | null,
): boolean {
  const longerThanADay = (raw: number | string | null) => (parseIntervalHours(raw) ?? 0) > 24;
  if (schedules && schedules.length > 0) {
    return !schedules.some((s) => s.scheduleKind === "interval" && longerThanADay(s.intervalHours));
  }
  if (scheduleType !== "scheduled") return true;
  return !longerThanADay(legacyIntervalHours);
}

function safeTz(timezone: string): ReturnType<typeof sql.raw> {
  const tz = isSupportedTimezone(timezone) ? timezone : "UTC";
  return sql.raw(`'${tz}'`);
}

/**
 * A half-open span of instants: `from` is the first instant inside it and
 * `to` is the first instant AFTER it. Every reader compares `>= from` and
 * `< to`. The analytics page and the PDF export both build theirs from civil
 * days with `parseDayRangeParam`, whose `end` edge is the start of the next
 * day, so the whole last day is inside whatever its length.
 *
 * `to` used to be inclusive. A range ending on a day then held only a dose
 * at that day's first instant, and two adjacent ranges shared the instant
 * between them, so a dose on it was counted in both.
 */
export interface DateRange {
  from?: Date;
  to?: Date;
}

// Common filter accepted by every analytics query. `medicationIds`
// restricts results to those medications; absent or empty means all.
export interface AnalyticsFilter extends DateRange {
  medicationIds?: string[];
  /**
   * The request's one clock. The stats and the daily series both stop at
   * "today", a hard day boundary; read from each query's own `new Date()`, two
   * queries of one page load either side of local midnight disagreed by a
   * whole day of expected doses. Absent, each reads the clock itself.
   */
  asOf?: Date;
}

/**
 * Resolve raw `?med=` query params against the ids the user actually
 * owns. Unknown ids are dropped and duplicates collapsed; an empty
 * result means "no filter" so garbage input falls back to all meds,
 * mirroring the date-param handling in the analytics page load.
 */
export function resolveMedicationFilter(
  requested: string[],
  ownedIds: Iterable<string>,
): string[] | undefined {
  if (requested.length === 0) return undefined;
  const owned = new Set(ownedIds);
  const valid = [...new Set(requested)].filter((id) => owned.has(id));
  return valid.length > 0 ? valid : undefined;
}

/**
 * The dose-log-side predicates that define "in this window", as a list.
 *
 * Returned unjoined so a LEFT JOIN can place them in its ON clause. Put
 * them in a WHERE instead and the null-extended rows are discarded, which
 * silently demotes the join back to an inner one — the exact shape that
 * hid every medication with no doses in the window.
 */
/**
 * The first instant of a preset window: local midnight of the civil day
 * `days` before today. Counted in day KEYS, never `now - days * 24h`, which
 * lands on the neighbouring date within an hour of midnight whenever a DST
 * transition lies in between.
 *
 * The one owner of that boundary. `resolveAnalyticsQuery` ends the previous
 * window on this same instant, which is what makes the two periods adjacent:
 * the previous window used to end at `now - days * 24h` while the current one
 * began at that day's MIDNIGHT, so every dose in between was counted in both.
 */
export function presetWindowStart(days: number, timezone: string, now: Date = new Date()): Date {
  const tz = isSupportedTimezone(timezone) ? timezone : "UTC";
  return wallClockToInstant(shiftDayKey(isoDayKey(now, tz), -days), "00:00", tz);
}

export type AnalyticsWindow = { from: Date; to: Date | null };

/**
 * The instants an analytics window covers, as every query on the page reads
 * them: `from` inclusive, `to` EXCLUSIVE (see `DateRange`). A custom range is
 * `[from, to)`. A filter naming `from` alone runs from that instant with no
 * upper bound: that is how the analytics page hands every query the ONE preset
 * boundary it resolved (`resolveAnalyticsQuery`'s `windowStart`), so a load
 * straddling local midnight cannot have half its queries start a day later
 * than the rest. With no `from` at all the window is the preset computed here,
 * and a lone `to` is ignored, as it always was.
 * Exported so a query on another table (the inventory ledger) covers the same
 * span as the dose queries instead of restating it.
 */
export function analyticsWindow(
  days: number,
  timezone: string,
  filter?: DateRange,
): AnalyticsWindow {
  if (filter?.from) return { from: filter.from, to: filter.to ?? null };
  return { from: presetWindowStart(days, timezone), to: null };
}

function doseLogScope(
  userId: string,
  days: number,
  timezone: string,
  filter?: AnalyticsFilter,
  status: DoseLogStatus | "any" = "taken",
) {
  const conditions = [eq(doseLogs.userId, userId)];
  if (status !== "any") conditions.push(eq(doseLogs.status, status));
  if (filter?.medicationIds && filter.medicationIds.length > 0) {
    conditions.push(inArray(doseLogs.medicationId, filter.medicationIds));
  }
  const window = analyticsWindow(days, timezone, filter);
  conditions.push(gte(doseLogs.takenAt, window.from));
  // Exclusive: `to` is the start of the day after the last one admitted.
  if (window.to) conditions.push(lt(doseLogs.takenAt, window.to));
  return conditions;
}

/** Every dose-log predicate for a window, ANDed. See `doseLogScope`. */
export function buildDateFilters(
  userId: string,
  days: number,
  timezone: string,
  filter?: AnalyticsFilter,
  status: DoseLogStatus | "any" = "taken",
) {
  return and(...doseLogScope(userId, days, timezone, filter, status));
}

export function calculateTrend(
  current: number,
  previous: number,
): { direction: "up" | "down" | "flat"; percent: number } {
  if (previous === 0 && current === 0) return { direction: "flat", percent: 0 };
  if (previous === 0) return { direction: "up", percent: 100 };
  const change = ((current - previous) / previous) * 100;
  const rounded = Math.round(Math.abs(change));
  if (rounded === 0) return { direction: "flat", percent: 0 };
  return { direction: change > 0 ? "up" : "down", percent: rounded };
}

export function calculateStreak(sortedDates: string[], timezone: string = "UTC"): number {
  if (sortedDates.length === 0) return 0;
  // A KEY, compared against sortedDates (which come from SQL `date(...)`) —
  // isoDayKey, never preferences.dateFormat. A locale that reordered the
  // fields would make the equality below never match, zeroing every streak.
  const today = isoDayKey(new Date(), timezone);
  if (sortedDates[0] !== today) return 0;
  let streak = 1;
  for (let i = 1; i < sortedDates.length; i++) {
    const prev = new Date(sortedDates[i - 1]);
    const curr = new Date(sortedDates[i]);
    const diffDays = (prev.getTime() - curr.getTime()) / 86400000;
    if (Math.round(diffDays) === 1) {
      streak++;
    } else {
      break;
    }
  }
  return streak;
}

// Both ratio helpers live in `analytics/status-breakdown.ts`, beside the fold
// that calls them. `getPerMedicationStats` below calls them too, and the
// re-export keeps every existing `$lib/server/analytics` import working.
export { calculateAdherence, calculateOveruse };

export async function getDailyDoseCounts(
  userId: string,
  days: number,
  timezone: string = "UTC",
  filter?: AnalyticsFilter,
) {
  return db
    .select({
      date: sql<string>`date(${doseLogs.takenAt} AT TIME ZONE ${safeTz(timezone)})`,
      count: sql<number>`count(*)::int`,
    })
    .from(doseLogs)
    .where(buildDateFilters(userId, days, timezone, filter))
    .groupBy(sql`date(${doseLogs.takenAt} AT TIME ZONE ${safeTz(timezone)})`)
    .orderBy(desc(sql`date(${doseLogs.takenAt} AT TIME ZONE ${safeTz(timezone)})`));
}

/**
 * Taken-dose counts per (civil day, medication) — what the daily adherence
 * series needs to cap each medication at its own expectation. Kept beside
 * `getDailyDoseCounts` rather than replacing it: that pooled count also feeds
 * total doses, the streak and the dose trend, which are factual counts.
 */
async function getDailyDoseCountsByMedication(
  userId: string,
  days: number,
  timezone: string = "UTC",
  filter?: AnalyticsFilter,
) {
  const day = sql<string>`date(${doseLogs.takenAt} AT TIME ZONE ${safeTz(timezone)})`;
  return db
    .select({
      date: day,
      medicationId: doseLogs.medicationId,
      count: sql<number>`count(*)::int`,
    })
    .from(doseLogs)
    .where(buildDateFilters(userId, days, timezone, filter))
    .groupBy(day, doseLogs.medicationId);
}

export async function getPerMedicationStats(
  userId: string,
  days: number,
  timezone: string = "UTC",
  filter?: AnalyticsFilter,
  options?: { includeAsNeeded?: boolean },
) {
  // The denominator's window is the dose window's own start, so the two
  // describe the same days. It used to be `now - days * 24h` for a preset
  // while the doses were counted from that day's local MIDNIGHT: at 15:00 the
  // numerator held nine more hours of doses than the denominator expected.
  const window = analyticsWindow(days, timezone, filter);
  const rangeFrom = window.from;
  // ...and it never runs past the start of today. A day that has not finished
  // has expected nothing yet: a range ending today charged this evening's
  // doses as Missed at 09:00, and one ending tomorrow charged tomorrow's too.
  // Stopping at today's local midnight, not at `now`, is what keeps "a partial
  // day is not charged" true all day: `clampEffectiveDays` counts a span
  // within two hours of a whole day as that day, so with a window that starts
  // on a local midnight, ending at `now` would charge today from 22:00 on.
  // A range that ended before today is untouched.
  const tz = isSupportedTimezone(timezone) ? timezone : "UTC";
  const todayStart = wallClockToInstant(isoDayKey(filter?.asOf ?? new Date(), tz), "00:00", tz);
  const rangeTo = window.to && window.to.getTime() < todayStart.getTime() ? window.to : todayStart;
  // What is SCORED against that denominator stops where it stops. The factual
  // counts below still run to the window's own end, so today's doses are
  // listed; but a dose taken (or skipped) today answers a slot the
  // denominator has not charged yet, and counted in the numerator it settled
  // a miss from a finished day: 7 of 9 taken over three finished days plus
  // this morning's dose read "1 missed, 88.9%".
  const scoredBefore = sql`${rangeTo.toISOString()}::timestamptz`;

  const medFilter =
    filter?.medicationIds && filter.medicationIds.length > 0
      ? [inArray(medications.id, filter.medicationIds)]
      : [];

  const [rows, schedulesByMed] = await Promise.all([
    db
      .select({
        medicationId: medications.id,
        medicationName: medications.name,
        colour: medications.colour,
        scheduleIntervalHours: medications.scheduleIntervalHours,
        scheduleType: medications.scheduleType,
        startedAt: medications.startedAt,
        endedAt: medications.endedAt,
        archivedAt: medications.archivedAt,
        status: doseLogs.status,
        // count(*) would report 1 for a medication with no doses at all —
        // an unmatched LEFT JOIN row is still a row. Counting the child key
        // is belt-and-braces rather than load-bearing: the status dispatch
        // below already leaves a null-status row at zero, so no test can
        // fail on this line alone (breaking BOTH does fail three). Kept
        // because it makes the row honest independently of that dispatch.
        events: sql<number>`count(${doseLogs.id})::int`,
        scoredEvents: sql<number>`(count(${doseLogs.id}) filter (where ${doseLogs.takenAt} < ${scoredBefore}))::int`,
        quantity: sql<number>`coalesce(sum(${doseLogs.quantity}), 0)::int`,
      })
      // Driven FROM medications, so a medication you have stopped taking
      // still reaches the denominator instead of vanishing from it.
      .from(medications)
      .leftJoin(
        doseLogs,
        and(
          eq(doseLogs.medicationId, medications.id),
          ...doseLogScope(userId, days, timezone, filter, "any"),
        ),
      )
      .where(and(eq(medications.userId, userId), ...medFilter))
      .groupBy(
        medications.id,
        medications.name,
        medications.colour,
        medications.scheduleIntervalHours,
        medications.scheduleType,
        medications.startedAt,
        medications.endedAt,
        medications.archivedAt,
        doseLogs.status,
      ),
    getSchedulesForUser(userId),
  ]);

  type Bucket = {
    medicationId: string;
    medicationName: string;
    colour: string;
    scheduleIntervalHours: string | null;
    scheduleType: string;
    startedAt: Date;
    endedAt: Date | null;
    archivedAt: Date | null;
    takenEvents: number;
    takenQuantity: number;
    skippedEvents: number;
    scoredTakenEvents: number;
    scoredSkippedEvents: number;
  };
  const buckets = new Map<string, Bucket>();
  for (const row of rows) {
    const b = buckets.get(row.medicationId) ?? {
      medicationId: row.medicationId,
      medicationName: row.medicationName,
      colour: row.colour,
      scheduleIntervalHours: row.scheduleIntervalHours,
      scheduleType: row.scheduleType,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      archivedAt: row.archivedAt,
      takenEvents: 0,
      takenQuantity: 0,
      skippedEvents: 0,
      scoredTakenEvents: 0,
      scoredSkippedEvents: 0,
    };
    // A medication with no doses in the window arrives as a single
    // null-status row, which matches neither branch and leaves the bucket
    // at zero — present in the results, credited with nothing.
    if (row.status === "taken") {
      b.takenEvents += row.events;
      b.takenQuantity += row.quantity;
      b.scoredTakenEvents += row.scoredEvents;
    } else if (row.status === "skipped") {
      b.skippedEvents += row.events;
      b.scoredSkippedEvents += row.scoredEvents;
    }
    buckets.set(row.medicationId, b);
  }

  // The civil days the denominator charges, each with its own bounds, for the
  // weekday-restricted rows below. Built once and shared by every medication.
  const chargedDays: { from: Date; to: Date; dayOfWeek: number }[] = [];
  if (rangeTo.getTime() > rangeFrom.getTime()) {
    const firstKey = isoDayKey(rangeFrom, tz);
    const span = inclusiveDayCount(firstKey, isoDayKey(new Date(rangeTo.getTime() - 1), tz));
    let from = wallClockToInstant(firstKey, "00:00", tz);
    for (let i = 0; i < span; i++) {
      const to = wallClockToInstant(shiftDayKey(firstKey, i + 1), "00:00", tz);
      // Clipped to the window, so a window that does not start or end on a
      // local midnight charges neither of its part days.
      chargedDays.push({
        from: from.getTime() < rangeFrom.getTime() ? rangeFrom : from,
        to: to.getTime() > rangeTo.getTime() ? rangeTo : to,
        dayOfWeek: dayOfWeekForDayKey(shiftDayKey(firstKey, i)),
      });
      from = to;
    }
  }

  const includeAsNeeded = options?.includeAsNeeded ?? false;

  return [...buckets.values()]
    .filter((b) => {
      if (includeAsNeeded) return true;
      const sched = schedulesByMed.get(b.medicationId);
      // Hide pure-PRN medications by default. Fall back to legacy
      // scheduleType column if no schedule rows exist yet (pre-backfill).
      if (sched && sched.length > 0) {
        return sched.some((s) => s.scheduleKind !== "prn");
      }
      return b.scheduleType !== "as_needed";
    })
    .map((b) => {
      const sched = schedulesByMed.get(b.medicationId) ?? [];
      const uniformPerDay = expectedUniformPerDayFor(
        sched,
        b.scheduleType,
        b.scheduleIntervalHours,
      );
      // Clamp the analytics window against this medication's lifecycle so
      // a med added yesterday isn't penalised for the days before it
      // existed, nor an archived one for the days after you stopped.
      const endsAt = lifecycleEnd(b);
      const effectiveDays = clampEffectiveDays(rangeFrom, rangeTo, b.startedAt, endsAt);
      // A weekday-restricted row is COUNTED, day by day, never spread as a
      // share of the week. `round(days / 7)` over 90 days holding 12 Mondays
      // expected 13 doses, so every Monday taken read "92.3%, Missed 1"; over
      // 30 days holding 5 it expected 4 and the PDF printed "Overuse: 25%".
      // Each day is charged by the same whole-day rule as the uniform part
      // (`clampEffectiveDays` over that day's own bounds), so a lifecycle
      // edge falling mid-day charges neither half.
      let onNamedWeekdays = 0;
      for (const day of chargedDays) {
        const doses = expectedOnWeekdaysFor(sched, day.dayOfWeek);
        if (doses > 0 && clampEffectiveDays(day.from, day.to, b.startedAt, endsAt) > 0) {
          onNamedWeekdays += doses;
        }
      }
      const expectedTotal = Math.round(uniformPerDay * effectiveDays) + onNamedWeekdays;
      return {
        medicationId: b.medicationId,
        medicationName: b.medicationName,
        colour: b.colour,
        scheduleIntervalHours: b.scheduleIntervalHours,
        scheduleType: b.scheduleType,
        doseCount: b.takenEvents,
        takenEvents: b.takenEvents,
        takenQuantity: b.takenQuantity,
        skippedEvents: b.skippedEvents,
        // The doses and skips inside the days `expectedTotal` charges. Every
        // ratio and the missed count read these, never the factual counts.
        scoredTakenEvents: b.scoredTakenEvents,
        scoredSkippedEvents: b.scoredSkippedEvents,
        expectedTotal,
        adherence: calculateAdherence(b.scoredTakenEvents, expectedTotal),
        overuse: calculateOveruse(b.scoredTakenEvents, expectedTotal),
      };
    });
}

/**
 * User-level dose status breakdown — "expected but unresolved", aggregated
 * PER MEDICATION by `foldDoseStatusBreakdown` (`analytics/status-breakdown.ts`),
 * which says why pooling first is a different and wrong quantity.
 *
 * `includeAsNeeded: true` stays, because the fold makes it safe. A medication
 * expecting nothing contributes 0 to every term by construction, so it cannot
 * perturb a ratio, while its doses stay in the honest counts. Flipping the flag
 * would fix the ratios by deleting real doses from the PDF's "Taken events"
 * line instead.
 */
export async function getDoseStatusBreakdown(
  userId: string,
  days: number,
  timezone: string = "UTC",
  filter?: AnalyticsFilter,
) {
  const stats = await getPerMedicationStats(userId, days, timezone, filter, {
    includeAsNeeded: true,
  });
  return foldDoseStatusBreakdown(stats);
}

export type DailyAdherencePoint = {
  date: string;
  doseCount: number;
  /**
   * False for today. Its `doseCount` is real; every scored field is zero,
   * because nothing is expected of a day until it is over.
   */
  finished: boolean;
  /** `expectedExact` rounded to one decimal, for display. */
  expected: number;
  /** The day's own credited-over-expected, a whole percent capped at 100. */
  adherence: number;
  /**
   * Taken doses credited that day, each medication capped at what it expected
   * (see the cap in `getDailyAdherenceSeries`), unrounded.
   */
  credited: number;
  /** Doses expected that day across every medication, unrounded. */
  expectedExact: number;
  /**
   * A medication on an interval longer than a day was running that day. It
   * is in `expectedExact` only on the days a dose falls due, and never in
   * `attributable`, so this is how the weekday chart knows it left one out.
   */
  omitsSparse: boolean;
  /**
   * The same two sums over day-attributable medications only
   * (`isDayAttributable`), which is what a per-weekday figure may use.
   */
  attributable: { credited: number; expected: number };
};

// Computed expected doses/day from the deprecated medications.scheduleType
// + medications.scheduleIntervalHours columns. Used as fallback when a
// medication has no rows in the medication_schedules table yet.
// Daily adherence. Each day's expectation is derived from the current set of
// schedules rather than a per-day historical reconstruction, so changing a
// dose schedule still re-rates the whole period. It IS computed per day,
// though (`expectedOnDayFor`): a fixed-time row counts on the weekdays it is
// set for and nowhere else. A medication's lifecycle
// IS respected per day, though: `isActiveOn` clamps against when it was
// started and when it was stopped, so adding or archiving mid-period no
// longer rewrites the days on either side.
//
// Each day's adherence aggregates PER MEDICATION, for the same reason
// `foldDoseStatusBreakdown` does: a medication's taken doses are credited
// only up to what that medication expected that day, and a medication
// expecting nothing (PRN, or outside its lifecycle) contributes 0 to every
// term. Pooling the day's doses first let an as-needed dose, or one
// medication's second dose, pay for another medication's missed one — a
// missed once-daily dose beside one paracetamol read 100%. `doseCount` stays
// the factual pooled count, because the dose-volume sparkline reads it.
//
// The cap is the day's expectation, except that a medication expecting LESS
// than one dose that day (every 48 hours, weekly) is credited a whole dose
// when it takes one. Capped at its fraction, a weekly medication taken every
// week earned 1/7 of a dose against a week expecting 1, and drew a flat 14%.
// Anything that pools days (`bucketTrend`, `adherenceByWeekday`) therefore
// divides the summed `credited` by the summed `expectedExact`, never averages
// the per-day `adherence`, which for such a medication is 100 on the dose day
// and 0 on the others.
//
// The series stops at today. A custom range may name tomorrow, and a day
// that has not started has nothing to chart.
export async function getDailyAdherenceSeries(
  userId: string,
  days: number,
  timezone: string = "UTC",
  filter?: AnalyticsFilter,
): Promise<DailyAdherencePoint[]> {
  const [dailyCounts, schedulesByMed, activeMeds] = await Promise.all([
    getDailyDoseCountsByMedication(userId, days, timezone, filter),
    getSchedulesForUser(userId),
    db
      .select({
        id: medications.id,
        scheduleType: medications.scheduleType,
        scheduleIntervalHours: medications.scheduleIntervalHours,
        startedAt: medications.startedAt,
        endedAt: medications.endedAt,
        archivedAt: medications.archivedAt,
      })
      .from(medications)
      // Scope expected-per-day to the same medications as the dose
      // counts, otherwise a filtered view would divide selected doses
      // by everyone's expected total.
      //
      // Archived medications are deliberately NOT filtered out here. The
      // flag carries no date, so excluding on it erased what had been
      // expected of you on every past day too — archiving a medication
      // retroactively improved your history. `archivedAt` closes the
      // window at the right instant instead.
      .where(
        and(
          eq(medications.userId, userId),
          ...(filter?.medicationIds && filter.medicationIds.length > 0
            ? [inArray(medications.id, filter.medicationIds)]
            : []),
        ),
      ),
  ]);

  // Per-medication expected-per-day so we can include only meds that
  // were active on a given day.
  const expectedByMed = activeMeds.map((med) => {
    const schedules = schedulesByMed.get(med.id);
    return {
      id: med.id,
      startedAt: med.startedAt,
      endsAt: lifecycleEnd(med),
      onDay: (dayOfWeek: number) =>
        expectedOnDayFor(schedules, med.scheduleType, med.scheduleIntervalHours, dayOfWeek),
      attributable: isDayAttributable(schedules, med.scheduleType, med.scheduleIntervalHours),
    };
  });

  const window = analyticsWindow(days, timezone, filter);

  const tz = isSupportedTimezone(timezone) ? timezone : "UTC";
  // Day KEYS for the series, matched against the SQL `AT TIME ZONE`
  // grouping — isoDayKey, never preferences.dateFormat.
  const formatter = isoDayKeyFormatter(tz);
  const fromKey = formatter(window.from);

  // How many civil days the series names, counted in day KEYS from the
  // first day through the last one the window admits: the day holding its
  // final instant (`to` is exclusive, so one millisecond before it), or
  // today for a preset, and never a day after today. Dividing the window's
  // milliseconds by 24h instead dropped the last day of a custom range, whose
  // doses the queries admit, and dropped today's bar from a preset before
  // local noon.
  const now = filter?.asOf ?? new Date();
  const lastInstant =
    window.to && window.to.getTime() - 1 < now.getTime() ? new Date(window.to.getTime() - 1) : now;
  // A range that starts after today names no day yet. `Math.max(1, …)` used
  // to turn that into one point dated tomorrow, expecting a full day.
  const todayKey = formatter(now);
  if (fromKey > todayKey) return [];
  const span = Math.max(1, inclusiveDayCount(fromKey, formatter(lastInstant)));

  // Taken doses per day: the factual pooled count, and per medication for
  // the capped adherence numerator.
  const countByDate = new Map<string, number>();
  const countByDateAndMed = new Map<string, Map<string, number>>();
  for (const row of dailyCounts) {
    countByDate.set(row.date, (countByDate.get(row.date) ?? 0) + row.count);
    let byMed = countByDateAndMed.get(row.date);
    if (!byMed) {
      byMed = new Map();
      countByDateAndMed.set(row.date, byMed);
    }
    byMed.set(row.medicationId, row.count);
  }

  // A medication on an interval longer than a day is scored as a running
  // balance, not day by day (`creditSparseDays`): resolved here, over the
  // whole series, before the walk below reads one day of it at a time.
  // Today's doses are left out with today's expectation, and the lifecycle
  // gate is the walk's own, so nothing accrues before the medication started
  // or after it stopped.
  const dayKeys = Array.from({ length: span }, (_, i) => shiftDayKey(fromKey, i));
  const dayStarts = dayKeys.map((key) => wallClockToInstant(key, "00:00", tz));
  const sparseByMed = new Map<string, SparseDayCredit[]>();
  // Days on which such a medication was running, whether or not a dose fell
  // due: the weekday chart leaves it out on all of them.
  const sparseRunning = dayKeys.map(() => false);
  for (const m of expectedByMed) {
    if (m.attributable) continue;
    const days = dayKeys.map((key, i) => {
      const finished = key < todayKey;
      const expected =
        finished && isActiveOn(dayStarts[i], m.startedAt, m.endsAt)
          ? m.onDay(dayOfWeekForDayKey(key))
          : 0;
      if (expected > 0) sparseRunning[i] = true;
      return { expected, taken: finished ? (countByDateAndMed.get(key)?.get(m.id) ?? 0) : 0 };
    });
    sparseByMed.set(m.id, creditSparseDays(days));
  }

  // Walk day KEYS, not a fixed 86_400_000 step from a local midnight. A
  // civil day is 23, 24, 24.5 or 25 hours, so the fixed step drifts across a
  // transition: measured on America/New_York with `now` a few days after the
  // November fall-back, a 14-point series rendered 2026-11-01 twice and
  // dropped 2026-11-04 — today's bar simply missing, for a fortnight after
  // every autumn transition. `shiftDayKey` is pure calendar arithmetic and
  // cannot drift; `wallClockToInstant` then gives each key's own midnight for
  // the lifecycle comparison.
  const series: DailyAdherencePoint[] = [];
  for (let i = 0; i < span; i++) {
    const dateKey = dayKeys[i];
    const day = dayStarts[i];
    const doseCount = countByDate.get(dateKey) ?? 0;
    const takenByMed = countByDateAndMed.get(dateKey);
    // Sum expected only across meds active on this specific day, and credit
    // each one's taken doses only up to its own expectation.
    const dayOfWeek = dayOfWeekForDayKey(dateKey);
    let expectedPerDay = 0;
    let creditedTaken = 0;
    const attributable = { credited: 0, expected: 0 };
    // Today is drawn for its doses and scored for nothing: an unfinished day
    // has expected nothing yet, exactly as in `getPerMedicationStats`. Scored
    // against the whole day's expectation, one of three doses taken by
    // breakfast plotted 33% on the trend and pulled its week down, and every
    // dose logged today moved a figure the headline holds still until
    // tomorrow.
    const finished = dateKey < todayKey;
    for (const m of expectedByMed) {
      const sparse = sparseByMed.get(m.id);
      if (sparse) {
        expectedPerDay += sparse[i].expected;
        creditedTaken += sparse[i].credited;
        continue;
      }
      const expected = finished && isActiveOn(day, m.startedAt, m.endsAt) ? m.onDay(dayOfWeek) : 0;
      const credited = Math.min(takenByMed?.get(m.id) ?? 0, expected);
      expectedPerDay += expected;
      creditedTaken += credited;
      attributable.expected += expected;
      attributable.credited += credited;
    }
    const point = { credited: creditedTaken, expectedExact: expectedPerDay, attributable };
    const adherence =
      expectedPerDay > 0 ? Math.min(100, Math.round((creditedTaken / expectedPerDay) * 100)) : 0;
    series.push({
      date: dateKey,
      doseCount,
      expected: Math.round(expectedPerDay * 10) / 10,
      adherence,
      finished,
      omitsSparse: sparseRunning[i],
      ...point,
    });
  }
  return series;
}

export async function getHourlyDistribution(
  userId: string,
  days: number,
  timezone: string = "UTC",
  filter?: AnalyticsFilter,
) {
  return db
    .select({
      hour: sql<number>`extract(hour from ${doseLogs.takenAt} AT TIME ZONE ${safeTz(timezone)})::int`,
      count: sql<number>`count(*)::int`,
    })
    .from(doseLogs)
    .where(buildDateFilters(userId, days, timezone, filter))
    .groupBy(sql`extract(hour from ${doseLogs.takenAt} AT TIME ZONE ${safeTz(timezone)})`)
    .orderBy(sql`extract(hour from ${doseLogs.takenAt} AT TIME ZONE ${safeTz(timezone)})`);
}

export async function getDayOfWeekDistribution(
  userId: string,
  days: number,
  timezone: string = "UTC",
  filter?: AnalyticsFilter,
) {
  return db
    .select({
      dayOfWeek: sql<number>`extract(dow from ${doseLogs.takenAt} AT TIME ZONE ${safeTz(timezone)})::int`,
      count: sql<number>`count(*)::int`,
    })
    .from(doseLogs)
    .where(buildDateFilters(userId, days, timezone, filter))
    .groupBy(sql`extract(dow from ${doseLogs.takenAt} AT TIME ZONE ${safeTz(timezone)})`)
    .orderBy(sql`extract(dow from ${doseLogs.takenAt} AT TIME ZONE ${safeTz(timezone)})`);
}

// Insight type moved to $lib/types so client components (InsightsCard)
// can import without crossing the $lib/server boundary. Re-exported
// here for backward-compatible callers.
export type { Insight } from "$lib/types";
import type { Insight, InsightSignal } from "$lib/types";

export type InsightInputs = {
  totalDoses: number;
  prevTotalDoses: number;
  avgAdherence: number;
  prevAvgAdherence: number;
  medStats: Array<{ medicationName: string; adherence: number; expectedTotal: number }>;
  dayOfWeek: Array<{ dayOfWeek: number; count: number }>;
  hourly: Array<{ hour: number; count: number }>;
  sideEffectsCount: number;
  topSideEffect: string | null;
  refillCriticalCount: number;
  streak: number;
  /** Median minutes from the scheduled time (negative = early), if measured. */
  timing?: { medianOffsetMinutes: number; sampleSize: number } | null;
};

const DAY_LABEL_FULL = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

export function buildInsights(input: InsightInputs): Insight[] {
  const out: Insight[] = [];

  // Only when this period expected something. A range of just today expects
  // nothing yet and averages to 0, which read "declined 100%" beside a
  // headline showing a dash. A real 0% (doses expected, none taken) still
  // reports.
  const scoredNow = input.medStats.some((m) => m.expectedTotal > 0);
  if (input.medStats.length >= 2 && input.prevAvgAdherence > 0 && scoredNow) {
    const delta = input.avgAdherence - input.prevAvgAdherence;
    if (Math.abs(delta) >= 5) {
      out.push({
        id: "adherence-trend",
        signal: delta > 0 ? "up" : "down",
        text: `Adherence ${delta > 0 ? "improved" : "declined"} ${Math.abs(delta)}% vs. previous period`,
      });
    }
  }

  if (input.medStats.length >= 2) {
    const sorted = [...input.medStats]
      .filter((m) => m.expectedTotal > 0)
      .sort((a, b) => b.adherence - a.adherence);
    if (sorted.length >= 2) {
      const top = sorted[0];
      out.push({
        id: "highest-adherence-med",
        signal: "up",
        text: `Highest adherence: ${top.medicationName} (${top.adherence}%)`,
      });
      const bottom = sorted[sorted.length - 1];
      if (bottom.adherence < 80) {
        out.push({
          id: "lowest-adherence-med",
          signal: "down",
          text: `Lowest adherence: ${bottom.medicationName} (${bottom.adherence}%)`,
        });
      }
    }
  }

  const totalDow = input.dayOfWeek.reduce((s, d) => s + d.count, 0);
  if (totalDow >= 7) {
    const avg = totalDow / 7;
    const worst = [...input.dayOfWeek].sort((a, b) => a.count - b.count)[0];
    if (worst && worst.count < avg * 0.7 && worst.count >= 0) {
      out.push({
        id: "worst-day",
        signal: "info",
        text: `Fewest doses on ${DAY_LABEL_FULL[worst.dayOfWeek]}`,
      });
    }
  }

  const totalHour = input.hourly.reduce((s, h) => s + h.count, 0);
  if (totalHour >= 5) {
    const peak = [...input.hourly].sort((a, b) => b.count - a.count)[0];
    if (peak && peak.count >= totalHour * 0.3) {
      const hh = peak.hour.toString().padStart(2, "0");
      out.push({
        id: "peak-hour",
        signal: "info",
        text: `Most consistent dosing time is ${hh}:00`,
      });
    }
  }

  if (input.refillCriticalCount > 0) {
    out.push({
      id: "refill-warning",
      signal: "needs-you",
      lead: REORDER_SOON,
      text:
        input.refillCriticalCount === 1
          ? `1 medication runs out within 7 days`
          : `${input.refillCriticalCount} medications run out within 7 days`,
    });
  }

  if (input.sideEffectsCount >= 3 && input.topSideEffect) {
    out.push({
      id: "side-effects",
      signal: "info",
      text: `${input.sideEffectsCount} side effects logged — most common: ${input.topSideEffect}`,
    });
  }

  // A statement of when doses were logged, never advice about when to take
  // them. Below five doses a median says nothing, and inside the on-time
  // band there is nothing to report.
  if (
    input.timing &&
    input.timing.sampleSize >= 5 &&
    Math.abs(input.timing.medianOffsetMinutes) > ON_TIME_MINUTES
  ) {
    const minutes = Math.abs(input.timing.medianOffsetMinutes);
    out.push({
      id: "timing-offset",
      signal: "info",
      text: `Doses are typically logged ${minutes} min ${
        input.timing.medianOffsetMinutes > 0 ? "after" : "before"
      } their scheduled time`,
    });
  }

  if (input.streak >= 3) {
    out.push({
      id: "streak",
      signal: "up",
      text: `Current streak: ${input.streak} days`,
    });
  }

  const SIGNAL_RANK: Record<InsightSignal, number> = { "needs-you": 0, down: 1, up: 2, info: 3 };
  return out.sort((a, b) => SIGNAL_RANK[a.signal] - SIGNAL_RANK[b.signal]).slice(0, 5);
}

// Mean abs-minute delta between fixed-time scheduled doses and actual
// taken time. Returns null when no fixed-time schedules or no taken
// doses fell on a med with such a schedule. Interval and PRN schedules
// are excluded — they have no anchor time to compare against.
export async function getScheduleVariance(
  userId: string,
  days: number,
  timezone: string = "UTC",
  filter?: AnalyticsFilter,
): Promise<{ avgMinutesOff: number; sampleSize: number } | null> {
  const tz = isSupportedTimezone(timezone) ? timezone : "UTC";

  const rows = await db
    .select({
      medicationId: doseLogs.medicationId,
      takenAt: doseLogs.takenAt,
    })
    .from(doseLogs)
    .where(buildDateFilters(userId, days, timezone, filter));

  if (rows.length === 0) return null;

  const schedulesByMed = await getSchedulesForUser(userId);

  const fixedTimesByMed = fixedTimeTargetsByMedication(schedulesByMed);

  if (fixedTimesByMed.size === 0) return null;

  // Format both wall-clock time and weekday in the user's tz so the
  // dayOfWeek check matches the schedule's local day rather than UTC.
  const localFmt = new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    weekday: "short",
    timeZone: tz,
  });
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };

  let total = 0;
  let count = 0;
  for (const row of rows) {
    const targets = fixedTimesByMed.get(row.medicationId);
    if (!targets) continue;
    const parts = localFmt.formatToParts(new Date(row.takenAt));
    const hour = Number(parts.find((p) => p.type === "hour")?.value);
    const minute = Number(parts.find((p) => p.type === "minute")?.value);
    const weekdayStr = parts.find((p) => p.type === "weekday")?.value ?? "";
    const weekday = weekdayMap[weekdayStr];
    if (!Number.isFinite(hour) || !Number.isFinite(minute) || weekday === undefined) continue;
    const offset = signedOffsetMinutes(hour * 60 + minute, weekday, targets);
    if (offset !== null) {
      total += Math.abs(offset);
      count++;
    }
  }

  if (count === 0) return null;
  return { avgMinutesOff: Math.round(total / count), sampleSize: count };
}

export async function getSideEffectStats(
  userId: string,
  days: number,
  timezone: string = "UTC",
  filter?: AnalyticsFilter,
) {
  const rows = await db
    .select({
      sideEffects: doseLogs.sideEffects,
      medicationName: medications.name,
    })
    .from(doseLogs)
    .innerJoin(medications, eq(doseLogs.medicationId, medications.id))
    .where(buildDateFilters(userId, days, timezone, filter));

  const effectCounts = new Map<string, { count: number; severities: Map<string, number> }>();
  const medEffects = new Map<string, Map<string, number>>();

  for (const row of rows) {
    if (!row.sideEffects) continue;
    for (const effect of row.sideEffects) {
      const existing = effectCounts.get(effect.name) ?? {
        count: 0,
        severities: new Map(),
      };
      existing.count++;
      existing.severities.set(effect.severity, (existing.severities.get(effect.severity) ?? 0) + 1);
      effectCounts.set(effect.name, existing);

      const medMap = medEffects.get(row.medicationName) ?? new Map();
      medMap.set(effect.name, (medMap.get(effect.name) ?? 0) + 1);
      medEffects.set(row.medicationName, medMap);
    }
  }

  return {
    frequency: [...effectCounts.entries()]
      .map(([name, { count, severities }]) => ({
        name,
        count,
        severities: Object.fromEntries(severities),
      }))
      .sort((a, b) => b.count - a.count),
    byMedication: [...medEffects.entries()].map(([medication, effects]) => ({
      medication,
      effects: [...effects.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count),
    })),
  };
}
