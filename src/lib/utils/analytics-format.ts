/**
 * Wording shared by the analytics page's detail sections. Labels only: every
 * date goes through `formatUserDate`, so the account's date-format preference
 * decides its field order here as everywhere else.
 */
import { formatUserDate, type DateFormat, type UserDateOptions } from "$lib/utils/time";

export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/**
 * A civil-date KEY as a label. The key already names a date in the user's
 * zone, so its UTC midnight is formatted in UTC to render that same date.
 */
export function dayKeyLabel(
  key: string,
  dateFormat: DateFormat,
  options: UserDateOptions = { year: false },
): string {
  const [y, m, d] = key.split("-").map(Number);
  return formatUserDate(new Date(Date.UTC(y, m - 1, d)), "UTC", dateFormat, options);
}

/**
 * "12 – 18 Oct", or the one date when a run is a single day. With `todayKey`,
 * both dates carry their year whenever either falls outside today's: a run
 * on the 1y preset read "28 Dec – 3 Jan" with nothing to say which.
 */
export function dayRangeLabel(
  fromKey: string,
  toKey: string,
  dateFormat: DateFormat,
  todayKey?: string,
): string {
  const options = { year: needsYear([fromKey, toKey], todayKey) };
  const from = dayKeyLabel(fromKey, dateFormat, options);
  return fromKey === toKey ? from : `${from} – ${dayKeyLabel(toKey, dateFormat, options)}`;
}

/**
 * Whether dates need their year to be unambiguous: when they do not all fall
 * in one calendar year, or (given `todayKey`) that year is not this one.
 * Keys are civil-date KEYS, so the year is their first four characters.
 */
export function needsYear(keys: readonly string[], todayKey?: string): boolean {
  const years = new Set(keys.map((key) => key.slice(0, 4)));
  if (todayKey) years.add(todayKey.slice(0, 4));
  return years.size > 1;
}

/** No doses were expected in the days a figure covers, so it has no percentage. */
export const NOTHING_EXPECTED = "No doses expected in the days counted";

/**
 * Doses taken that the percentage beside them does not score yet. Nearly
 * always today's, but a dose may be timed a few minutes ahead, which near
 * midnight is tomorrow: the wording says when they count, not which day.
 */
export function unscoredNote(count: number): string {
  return count > 0 ? ` · ${count} more, counted once the day is over` : "";
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** A signed whole number with a real minus sign: "+3", "−2", "0". */
export function signed(value: number): string {
  if (value === 0) return "0";
  return `${value > 0 ? "+" : "−"}${Math.abs(value)}`;
}

/** Minutes from the scheduled time, said in words. Negative is early. */
export function offsetPhrase(minutes: number): string {
  if (minutes === 0) return "on time";
  const size = Math.abs(minutes);
  const amount = size >= 60 ? `${Math.floor(size / 60)}h ${size % 60}m` : `${size} min`;
  return `${amount.replace(" 0m", "")} ${minutes > 0 ? "late" : "early"}`;
}

/** How a comparison row's change reads; `null` when either side is unmeasured. */
export function changeLabel(row: {
  unit: "count" | "percent";
  current: number | null;
  previous: number | null;
}): string | null {
  if (row.current === null || row.previous === null) return null;
  const diff = signed(row.current - row.previous);
  return row.unit === "percent" ? `${diff} pts` : diff;
}

/** 0 for an empty cell, otherwise 1–4 by share of the busiest cell. */
export function gridLevel(count: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0 || max <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((count / max) * 4))) as 1 | 2 | 3 | 4;
}
