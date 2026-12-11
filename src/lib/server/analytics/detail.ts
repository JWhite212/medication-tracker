// The analytics page's detail sections, derived from rows already in hand.
//
// Pure: no database, no clock. `analytics/events.ts` fetches the rows and
// `analytics/page-data.ts` calls these and assembles the payload. Two rules
// hold for everything here.
//
// Nothing re-derives a quantity that already has an owner. Expected doses,
// adherence and missed counts arrive computed (`getPerMedicationStats`,
// `getDailyAdherenceSeries`, `missedFor`); this module only regroups them.
//
// A medication with no scheduled rate has no adherence, no expectation and
// no missed count. Those fields are `null` for it, never 0, so the page can
// say nothing rather than print a number nobody measured.
import type { SideEffect } from "$lib/types";
import type { DoseLogStatus, InventoryEventType } from "$lib/server/db/schema";
import {
  dayOfWeekForDayKey,
  inclusiveDayCount,
  isoClockTime,
  isoDayKeyFormatter,
} from "$lib/utils/time";
import { isSupportedTimezone } from "$lib/utils/timezones";
import { lifecycleEnd } from "$lib/server/analytics/lifecycle";
import { missedFor } from "$lib/server/analytics/status-breakdown";

export type DoseEvent = {
  id: string;
  medicationId: string;
  takenAt: Date;
  quantity: number;
  status: DoseLogStatus;
  sideEffects: SideEffect[] | null;
};

/** One civil day of `getDailyAdherenceSeries`: the page's day axis. */
export type DayPoint = { date: string; doseCount: number; expected: number; adherence: number };

const safeZone = (timezone: string) => (isSupportedTimezone(timezone) ? timezone : "UTC");

/**
 * The civil day, weekday and wall clock an instant falls on in the user's
 * zone. The weekday is read off the day KEY, never the instant, for the
 * reason `dayOfWeekForDayKey` exists.
 */
function localClock(timezone: string) {
  const tz = safeZone(timezone);
  const keyOf = isoDayKeyFormatter(tz);
  return (instant: Date) => {
    const dayKey = keyOf(instant);
    const [hour, minute] = isoClockTime(instant, tz).split(":").map(Number);
    return { dayKey, weekday: dayOfWeekForDayKey(dayKey), hour, minutes: hour * 60 + minute };
  };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

// ---------------------------------------------------------------------------
// Runs of days
// ---------------------------------------------------------------------------

export type DayRun = { days: number; fromKey: string; toKey: string };

export type RunSummary = {
  totalDays: number;
  /** Days with at least one taken dose. */
  activeDays: number;
  /** The longest run of consecutive days that each had a dose. */
  longestStreak: DayRun | null;
  /**
   * The longest run of dose-free days with a dose day on BOTH sides. The days
   * before the first dose and after the last are not a break between doses:
   * the first may predate the medication, and the second is still open.
   */
  longestBreak: DayRun | null;
};

export function summariseRuns(series: readonly DayPoint[]): RunSummary {
  let activeDays = 0;
  let longestStreak: DayRun | null = null;
  let longestBreak: DayRun | null = null;
  let streakStart = -1;
  let breakStart = -1;
  let seenActive = false;

  const longer = (best: DayRun | null, from: number, to: number): DayRun | null => {
    const days = to - from + 1;
    if (best && best.days >= days) return best;
    return { days, fromKey: series[from].date, toKey: series[to].date };
  };

  series.forEach((day, i) => {
    if (day.doseCount > 0) {
      activeDays += 1;
      if (breakStart >= 0 && seenActive) longestBreak = longer(longestBreak, breakStart, i - 1);
      breakStart = -1;
      seenActive = true;
      if (streakStart < 0) streakStart = i;
      longestStreak = longer(longestStreak, streakStart, i);
    } else {
      streakStart = -1;
      if (breakStart < 0) breakStart = i;
    }
  });

  return { totalDays: series.length, activeDays, longestStreak, longestBreak };
}

export type WeekdayAdherence = {
  dayOfWeek: number;
  /** Doses credited over doses expected across this weekday's finished days. */
  adherence: number | null;
  /** How many of this weekday's finished days expected a dose. */
  days: number;
};

/** The part of a series day the weekday figures read. */
export type WeekdayPoint = {
  date: string;
  /** Day-attributable medications only: see `isDayAttributable`. */
  attributable: { credited: number; expected: number };
};

/**
 * Adherence by weekday: every credited dose on, say, the window's Mondays
 * over every dose those Mondays expected, capped at 100. A ratio of sums, not
 * a mean of daily percentages, so a Monday expecting three doses weighs three
 * times one expecting one. A day that expected nothing adds nothing, and a
 * weekday with no such day reads `null`.
 *
 * Two things are left out, both because the figure would otherwise blame a
 * weekday for something that is not a miss:
 *
 * - **Today and anything after it** (`date >= todayKey`, the account's own
 *   civil day). Today is unfinished: on a Thursday morning with the evening
 *   dose still ahead it read "Thu 50%".
 * - **Medications on an interval longer than a day**, by reading the
 *   `attributable` pair. A weekly dose belongs to no weekday.
 */
export function adherenceByWeekday(
  series: readonly WeekdayPoint[],
  todayKey: string,
): WeekdayAdherence[] {
  const sums = Array.from({ length: 7 }, () => ({ credited: 0, expected: 0, days: 0 }));
  for (const day of series) {
    if (day.date >= todayKey) continue;
    if (day.attributable.expected <= 0) continue;
    const slot = sums[dayOfWeekForDayKey(day.date)];
    slot.credited += day.attributable.credited;
    slot.expected += day.attributable.expected;
    slot.days += 1;
  }
  return sums.map(({ credited, expected, days }, dayOfWeek) => ({
    dayOfWeek,
    adherence: days > 0 ? Math.min(100, Math.round((credited / expected) * 100)) : null,
    days,
  }));
}

/**
 * Did the weekday figures leave a scheduled medication out? True when a
 * medication on an interval longer than a day was running on some finished
 * day, which the series marks. Read off the series so it respects the same
 * lifecycle, filter and window as the figures it annotates.
 *
 * It used to compare the day's full expectation with its attributable one.
 * Such a medication now expects a dose only on the day one falls due, so over
 * a window too short for that (a weekly injection across six days) no day
 * differed and the note vanished while the medication was still left out.
 */
export function weekdayAdherenceOmits(
  series: readonly { date: string; omitsSparse: boolean }[],
  todayKey: string,
): boolean {
  return series.some((day) => day.date < todayKey && day.omitsSparse);
}

// ---------------------------------------------------------------------------
// Buckets along the day axis
// ---------------------------------------------------------------------------

/** Days up to a month are drawn one by one; longer windows by week. */
const DAILY_BUCKET_LIMIT = 31;

export type BucketPlan = { size: 1 | 7; starts: string[] };

export function planBuckets(series: readonly { date: string }[]): BucketPlan {
  const size = series.length > DAILY_BUCKET_LIMIT ? 7 : 1;
  return { size, starts: series.filter((_, i) => i % size === 0).map((d) => d.date) };
}

/**
 * Which bucket a civil day belongs to. A day just outside the axis (the
 * series stops a day short of a custom range's last date) goes to the
 * nearest bucket instead of being dropped, so no dose vanishes from a chart.
 */
export function bucketIndexOf(plan: BucketPlan, dayKey: string): number | null {
  if (plan.starts.length === 0) return null;
  const offset = inclusiveDayCount(plan.starts[0], dayKey) - 1;
  return Math.min(plan.starts.length - 1, Math.max(0, Math.floor(offset / plan.size)));
}

// ---------------------------------------------------------------------------
// When doses happen
// ---------------------------------------------------------------------------

/** Taken doses by `[weekday][hour]`, both in the user's zone. */
export function weekGrid(events: readonly DoseEvent[], timezone: string): number[][] {
  const clock = localClock(timezone);
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  for (const event of events) {
    if (event.status !== "taken") continue;
    const { weekday, hour } = clock(event.takenAt);
    grid[weekday][hour] += 1;
  }
  return grid;
}

/** Skipped doses by weekday, in the user's zone. */
export function skipsByWeekday(events: readonly DoseEvent[], timezone: string): number[] {
  const clock = localClock(timezone);
  const counts = Array.from({ length: 7 }, () => 0);
  for (const event of events) {
    if (event.status === "skipped") counts[clock(event.takenAt).weekday] += 1;
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Timing against the schedule
// ---------------------------------------------------------------------------

export type FixedTarget = { minutes: number; daysOfWeek: number[] | null };

type ScheduleRow = {
  scheduleKind: string;
  timeOfDay: string | null;
  daysOfWeek: number[] | null;
};

/**
 * Each medication's fixed clock times, with the weekdays they apply to
 * (`null` = every day). Interval and as-needed schedules have no clock time
 * to compare a dose against and are left out.
 */
export function fixedTimeTargetsByMedication(
  schedulesByMed: ReadonlyMap<string, readonly ScheduleRow[]>,
): Map<string, FixedTarget[]> {
  const out = new Map<string, FixedTarget[]>();
  for (const [medId, schedules] of schedulesByMed) {
    const targets: FixedTarget[] = [];
    for (const s of schedules) {
      if (s.scheduleKind !== "fixed_time" || !s.timeOfDay) continue;
      const [hh, mm] = s.timeOfDay.split(":").map(Number);
      if (!Number.isFinite(hh) || !Number.isFinite(mm)) continue;
      const restrictedDays = s.daysOfWeek && s.daysOfWeek.length > 0 ? s.daysOfWeek : null;
      targets.push({ minutes: hh * 60 + mm, daysOfWeek: restrictedDays });
    }
    if (targets.length > 0) out.set(medId, targets);
  }
  return out;
}

/**
 * Minutes between a dose and the nearest scheduled OCCURRENCE: negative is
 * early, positive late. `null` when none falls within twelve hours.
 *
 * Each target is tried on the dose's own civil day and on the day either
 * side, and each of those three only if that weekday is one the target
 * applies to. So 23:50 against 00:05 is 15 minutes early when tomorrow has
 * that slot, and is not matched to it when tomorrow does not.
 *
 * It used to wrap the clock round midnight but test the target against the
 * dose's own weekday only. A Sunday 23:50 dose for a Monday-only 00:05 slot
 * was dropped from the timing figures, and a Monday 23:50 dose was scored 15
 * minutes early for a Tuesday slot that does not exist.
 */
export function signedOffsetMinutes(
  takenMinutes: number,
  weekday: number,
  targets: readonly FixedTarget[],
): number | null {
  let best: number | null = null;
  for (const target of targets) {
    // Same day first, so an exact twelve-hour tie keeps the same-day sign.
    for (const dayShift of [0, -1, 1]) {
      const day = (weekday + dayShift + 7) % 7;
      if (target.daysOfWeek !== null && !target.daysOfWeek.includes(day)) continue;
      const delta = takenMinutes - (target.minutes + dayShift * 1440);
      if (Math.abs(delta) > 720) continue;
      if (best === null || Math.abs(delta) < Math.abs(best)) best = delta;
    }
  }
  return best;
}

/** A dose within this many minutes of its scheduled time is "on time". */
export const ON_TIME_MINUTES = 15;

export const TIMING_BUCKETS = [
  { key: "early-60", label: "Over 1h early" },
  { key: "early", label: "15–60 min early" },
  { key: "on-time", label: "Within 15 min" },
  { key: "late", label: "15–60 min late" },
  { key: "late-60", label: "Over 1h late" },
] as const;

export type TimingBucketKey = (typeof TIMING_BUCKETS)[number]["key"];

export function timingBucketOf(offsetMinutes: number): TimingBucketKey {
  if (offsetMinutes < -60) return "early-60";
  if (offsetMinutes < -ON_TIME_MINUTES) return "early";
  if (offsetMinutes <= ON_TIME_MINUTES) return "on-time";
  if (offsetMinutes <= 60) return "late";
  return "late-60";
}

export type TimingSummary = {
  /** Taken doses of medications that have a fixed time on that weekday. */
  sampleSize: number;
  /** Negative = typically early, positive = typically late. */
  medianOffsetMinutes: number;
  onTimeCount: number;
  buckets: { key: TimingBucketKey; label: string; count: number }[];
  perMedication: Record<string, { sampleSize: number; medianOffsetMinutes: number }>;
};

/**
 * How close taken doses were to their scheduled clock time.
 *
 * Compared against the schedule as it stands NOW, the same rule
 * `getScheduleVariance` applies: a schedule row's `effectiveFrom` is rewritten
 * by every save of the medication, so it cannot say which times applied to an
 * older dose, and clipping on it would throw away most of an account's
 * history after any edit. The page says so beside the chart.
 */
export function timingAgainstSchedule(
  events: readonly DoseEvent[],
  targetsByMed: ReadonlyMap<string, readonly FixedTarget[]>,
  timezone: string,
): TimingSummary | null {
  if (targetsByMed.size === 0) return null;
  const clock = localClock(timezone);
  const all: number[] = [];
  const byMed = new Map<string, number[]>();

  for (const event of events) {
    if (event.status !== "taken") continue;
    const targets = targetsByMed.get(event.medicationId);
    if (!targets) continue;
    const { minutes, weekday } = clock(event.takenAt);
    const offset = signedOffsetMinutes(minutes, weekday, targets);
    if (offset === null) continue;
    all.push(offset);
    const list = byMed.get(event.medicationId) ?? [];
    list.push(offset);
    byMed.set(event.medicationId, list);
  }

  if (all.length === 0) return null;

  const counts = new Map<TimingBucketKey, number>();
  for (const offset of all) {
    const key = timingBucketOf(offset);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return {
    sampleSize: all.length,
    medianOffsetMinutes: median(all),
    onTimeCount: counts.get("on-time") ?? 0,
    buckets: TIMING_BUCKETS.map(({ key, label }) => ({ key, label, count: counts.get(key) ?? 0 })),
    perMedication: Object.fromEntries(
      [...byMed].map(([medId, offsets]) => [
        medId,
        { sampleSize: offsets.length, medianOffsetMinutes: median(offsets) },
      ]),
    ),
  };
}

// ---------------------------------------------------------------------------
// One medication at a time
// ---------------------------------------------------------------------------

/** The fields of a `getPerMedicationStats` row this module reads. */
export type MedicationStatRow = {
  medicationId: string;
  medicationName: string;
  colour: string;
  takenEvents: number;
  takenQuantity: number;
  skippedEvents: number;
  /** Doses inside the days `expectedTotal` charges. Absent: `takenEvents`. */
  scoredTakenEvents?: number;
  expectedTotal: number;
  adherence: number;
};

export type MedicationDetail = {
  medicationId: string;
  medicationName: string;
  colour: string;
  isArchived: boolean;
  kind: "scheduled" | "as-needed";
  takenEvents: number;
  takenQuantity: number;
  skippedEvents: number;
  /** The taken doses `adherence` is scored on: those before today. */
  scoredTakenEvents: number;
  /** `null` for an as-needed medication: nothing was expected of it. */
  expectedTotal: number | null;
  missedEvents: number | null;
  adherence: number | null;
  /** Civil days with at least one taken dose. */
  activeDays: number;
  firstTakenAt: Date | null;
  lastTakenAt: Date | null;
  /** Between consecutive taken doses; `null` with fewer than two. */
  longestIntervalMs: number | null;
  medianIntervalMs: number | null;
  timing: { sampleSize: number; medianOffsetMinutes: number } | null;
  /** Side effects recorded on this medication's taken doses. */
  sideEffectCount: number;
  /** Taken doses per bucket of the day axis. */
  spark: number[];
};

export function medicationDetails(input: {
  /** Every medication, as-needed included (`includeAsNeeded: true`). */
  allStats: readonly MedicationStatRow[];
  /** Ids `getPerMedicationStats` returns by default: the scheduled ones. */
  scheduledIds: ReadonlySet<string>;
  archivedIds: ReadonlySet<string>;
  events: readonly DoseEvent[];
  plan: BucketPlan;
  timing: TimingSummary | null;
  timezone: string;
}): MedicationDetail[] {
  const { allStats, scheduledIds, archivedIds, events, plan, timing, timezone } = input;
  const clock = localClock(timezone);

  const takenByMed = new Map<string, DoseEvent[]>();
  for (const event of events) {
    if (event.status !== "taken") continue;
    const list = takenByMed.get(event.medicationId) ?? [];
    list.push(event);
    takenByMed.set(event.medicationId, list);
  }

  return allStats
    .filter((s) => s.takenEvents + s.skippedEvents > 0 || s.expectedTotal > 0)
    .map((s) => {
      const taken = [...(takenByMed.get(s.medicationId) ?? [])].sort(
        (a, b) => a.takenAt.getTime() - b.takenAt.getTime(),
      );
      const days = new Set<string>();
      const spark = plan.starts.map(() => 0);
      let sideEffectCount = 0;
      const intervals: number[] = [];
      taken.forEach((event, i) => {
        const { dayKey } = clock(event.takenAt);
        days.add(dayKey);
        const bucket = bucketIndexOf(plan, dayKey);
        if (bucket !== null) spark[bucket] += 1;
        sideEffectCount += event.sideEffects?.length ?? 0;
        if (i > 0) intervals.push(event.takenAt.getTime() - taken[i - 1].takenAt.getTime());
      });

      const scheduled = scheduledIds.has(s.medicationId);
      return {
        medicationId: s.medicationId,
        medicationName: s.medicationName,
        colour: s.colour,
        isArchived: archivedIds.has(s.medicationId),
        kind: scheduled ? ("scheduled" as const) : ("as-needed" as const),
        takenEvents: s.takenEvents,
        takenQuantity: s.takenQuantity,
        skippedEvents: s.skippedEvents,
        scoredTakenEvents: s.scoredTakenEvents ?? s.takenEvents,
        expectedTotal: scheduled ? s.expectedTotal : null,
        missedEvents: scheduled ? missedFor(s) : null,
        adherence: scheduled && s.expectedTotal > 0 ? s.adherence : null,
        activeDays: days.size,
        firstTakenAt: taken[0]?.takenAt ?? null,
        lastTakenAt: taken[taken.length - 1]?.takenAt ?? null,
        longestIntervalMs: intervals.length > 0 ? Math.max(...intervals) : null,
        medianIntervalMs: intervals.length > 0 ? median(intervals) : null,
        timing: timing?.perMedication[s.medicationId] ?? null,
        sideEffectCount,
        spark,
      };
    });
}

// ---------------------------------------------------------------------------
// Side effects over time
// ---------------------------------------------------------------------------

export type SideEffectTimeline = {
  /** Taken doses in the window, and how many of them carried a side effect. */
  takenDoses: number;
  dosesWithEffects: number;
  bySeverity: Record<SideEffect["severity"], number>;
  buckets: { start: string; total: number; severe: number }[];
};

export function sideEffectTimeline(
  events: readonly DoseEvent[],
  plan: BucketPlan,
  timezone: string,
): SideEffectTimeline {
  const clock = localClock(timezone);
  const buckets = plan.starts.map((start) => ({ start, total: 0, severe: 0 }));
  const bySeverity = { mild: 0, moderate: 0, severe: 0 };
  let takenDoses = 0;
  let dosesWithEffects = 0;

  for (const event of events) {
    if (event.status !== "taken") continue;
    takenDoses += 1;
    const effects = event.sideEffects ?? [];
    if (effects.length === 0) continue;
    dosesWithEffects += 1;
    const index = bucketIndexOf(plan, clock(event.takenAt).dayKey);
    for (const effect of effects) {
      if (effect.severity in bySeverity) bySeverity[effect.severity] += 1;
      if (index === null) continue;
      buckets[index].total += 1;
      if (effect.severity === "severe") buckets[index].severe += 1;
    }
  }

  return { takenDoses, dosesWithEffects, bySeverity, buckets };
}

// ---------------------------------------------------------------------------
// Stock
// ---------------------------------------------------------------------------

export type InventoryEvent = {
  id: string;
  medicationId: string;
  eventType: InventoryEventType;
  quantityChange: number;
  previousCount: number | null;
  newCount: number | null;
  createdAt: Date;
};

export type MedicationFact = {
  id: string;
  name: string;
  colour: string;
  isArchived: boolean;
  startedAt: Date;
  endedAt: Date | null;
  archivedAt: Date | null;
  inventoryCount: number | null;
};

const DOSE_MOVEMENTS: ReadonlySet<InventoryEventType> = new Set([
  "dose_taken",
  "dose_deleted",
  "dose_restored",
  "dose_quantity_updated",
]);

export type StockEntry = {
  medicationId: string;
  medicationName: string;
  colour: string;
  /** The count now; `null` when the medication does not track stock. */
  currentCount: number | null;
  refills: number;
  refillUnits: number;
  lastRefillAt: Date | null;
  /** Manual adjustments and corrections. */
  adjustments: number;
  /**
   * Net doses the ledger took out for logged doses, deletions netted off.
   * NEGATIVE when the window gave more back than it took: a dose logged
   * before the window and removed inside it leaves only its credit here.
   */
  dosesDeducted: number;
  /** The count after each ledger entry, oldest first, led by the opening count. */
  levels: number[];
};

/**
 * What the inventory ledger recorded per medication in the window. A count
 * typed into the medication form writes no ledger row, so `levels` can step
 * without an entry explaining it; the page says so.
 *
 * A medication that stopped (`lifecycleEnd`: ended or archived) before
 * `windowStart` and has no ledger row in the window is left out: one archived
 * a year ago used to get a "No net stock change" row in every period since.
 * A ledger row in the window keeps it, whenever it stopped.
 */
export function stockHistory(
  inventoryEvents: readonly InventoryEvent[],
  facts: readonly MedicationFact[],
  windowStart: Date,
): StockEntry[] {
  const byMed = new Map<string, InventoryEvent[]>();
  for (const event of inventoryEvents) {
    const list = byMed.get(event.medicationId) ?? [];
    list.push(event);
    byMed.set(event.medicationId, list);
  }

  const out: StockEntry[] = [];
  for (const med of facts) {
    const events = byMed.get(med.id) ?? [];
    if (med.inventoryCount === null && events.length === 0) continue;
    const stoppedAt = lifecycleEnd(med);
    if (events.length === 0 && stoppedAt !== null && stoppedAt.getTime() < windowStart.getTime()) {
      continue;
    }

    const entry: StockEntry = {
      medicationId: med.id,
      medicationName: med.name,
      colour: med.colour,
      currentCount: med.inventoryCount,
      refills: 0,
      refillUnits: 0,
      lastRefillAt: null,
      adjustments: 0,
      dosesDeducted: 0,
      levels: [],
    };
    for (const event of events) {
      if (event.eventType === "refill") {
        entry.refills += 1;
        entry.refillUnits += event.quantityChange;
        entry.lastRefillAt = event.createdAt;
      } else if (DOSE_MOVEMENTS.has(event.eventType)) {
        entry.dosesDeducted -= event.quantityChange;
      } else {
        entry.adjustments += 1;
      }
      if (event.newCount === null) continue;
      if (entry.levels.length === 0 && event.previousCount !== null) {
        entry.levels.push(event.previousCount);
      }
      entry.levels.push(event.newCount);
    }
    out.push(entry);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Recent activity
// ---------------------------------------------------------------------------

export type ActivityKind =
  | "taken"
  | "skipped"
  | "missed"
  | "refill"
  | "adjustment"
  | "started"
  | "archived";

export type ActivityItem = {
  id: string;
  at: Date;
  kind: ActivityKind;
  medicationName: string;
  colour: string;
  /** Doses for a taken row, signed units for a refill or adjustment. */
  quantity: number | null;
};

export const RECENT_ACTIVITY_LIMIT = 12;

/**
 * The newest things that happened in the window, across doses, stock and
 * medication lifecycle, newest first. Ledger rows that only mirror a dose
 * (`dose_taken` and its inverses) are left out: the dose itself is listed.
 */
export function recentActivity(input: {
  events: readonly DoseEvent[];
  inventoryEvents: readonly InventoryEvent[];
  facts: readonly MedicationFact[];
  window: { from: Date; to: Date | null };
  limit?: number;
}): ActivityItem[] {
  const { events, inventoryEvents, facts, window, limit = RECENT_ACTIVITY_LIMIT } = input;
  const medById = new Map(facts.map((m) => [m.id, m]));
  // `to` is exclusive, as it is in the queries that fetched these rows.
  const inWindow = (at: Date) =>
    at.getTime() >= window.from.getTime() &&
    (window.to === null || at.getTime() < window.to.getTime());

  const items: ActivityItem[] = [];
  for (const event of events) {
    const med = medById.get(event.medicationId);
    if (!med) continue;
    items.push({
      id: `dose:${event.id}`,
      at: event.takenAt,
      kind: event.status,
      medicationName: med.name,
      colour: med.colour,
      quantity: event.status === "taken" ? event.quantity : null,
    });
  }
  for (const event of inventoryEvents) {
    if (DOSE_MOVEMENTS.has(event.eventType)) continue;
    const med = medById.get(event.medicationId);
    if (!med) continue;
    items.push({
      id: `stock:${event.id}`,
      at: event.createdAt,
      kind: event.eventType === "refill" ? "refill" : "adjustment",
      medicationName: med.name,
      colour: med.colour,
      quantity: event.quantityChange,
    });
  }
  for (const med of facts) {
    if (inWindow(med.startedAt)) {
      items.push({
        id: `started:${med.id}`,
        at: med.startedAt,
        kind: "started",
        medicationName: med.name,
        colour: med.colour,
        quantity: null,
      });
    }
    if (med.archivedAt && inWindow(med.archivedAt)) {
      items.push({
        id: `archived:${med.id}`,
        at: med.archivedAt,
        kind: "archived",
        medicationName: med.name,
        colour: med.colour,
        quantity: null,
      });
    }
  }

  return items
    .sort((a, b) => b.at.getTime() - a.at.getTime() || a.id.localeCompare(b.id))
    .slice(0, limit);
}
