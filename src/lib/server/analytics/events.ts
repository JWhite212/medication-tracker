import { and, asc, eq, gte, inArray, lt } from "drizzle-orm";
import { db } from "$lib/server/db";
import { doseLogs, inventoryEvents, medications } from "$lib/server/db/schema";
import { analyticsWindow, buildDateFilters, type AnalyticsFilter } from "$lib/server/analytics";

/**
 * The raw rows the analytics page's detail sections are derived from.
 *
 * Three queries and no arithmetic: everything computed from them lives in
 * `analytics/detail.ts`, which is pure. Each query covers exactly the window
 * the rest of the page covers, by reusing `buildDateFilters` /
 * `analyticsWindow` rather than restating the bounds, so a section built from
 * these rows describes the same doses as the stat cards above it.
 */

/**
 * Every dose row in the window, whatever its status, oldest first.
 *
 * `notes` is deliberately not selected: nothing on the analytics page shows
 * a note, and the row set is held in memory for the whole composition.
 */
export async function getDoseEvents(
  userId: string,
  days: number,
  timezone: string = "UTC",
  filter?: AnalyticsFilter,
) {
  return db
    .select({
      id: doseLogs.id,
      medicationId: doseLogs.medicationId,
      takenAt: doseLogs.takenAt,
      quantity: doseLogs.quantity,
      status: doseLogs.status,
      sideEffects: doseLogs.sideEffects,
    })
    .from(doseLogs)
    .where(buildDateFilters(userId, days, timezone, filter, "any"))
    .orderBy(asc(doseLogs.takenAt), asc(doseLogs.id));
}

/** Every inventory ledger row created in the window, oldest first. */
export async function getInventoryEvents(
  userId: string,
  days: number,
  timezone: string = "UTC",
  filter?: AnalyticsFilter,
) {
  const window = analyticsWindow(days, timezone, filter);
  return db
    .select({
      id: inventoryEvents.id,
      medicationId: inventoryEvents.medicationId,
      eventType: inventoryEvents.eventType,
      quantityChange: inventoryEvents.quantityChange,
      previousCount: inventoryEvents.previousCount,
      newCount: inventoryEvents.newCount,
      createdAt: inventoryEvents.createdAt,
    })
    .from(inventoryEvents)
    .where(
      and(
        eq(inventoryEvents.userId, userId),
        gte(inventoryEvents.createdAt, window.from),
        ...(window.to ? [lt(inventoryEvents.createdAt, window.to)] : []),
        ...(filter?.medicationIds && filter.medicationIds.length > 0
          ? [inArray(inventoryEvents.medicationId, filter.medicationIds)]
          : []),
      ),
    )
    .orderBy(asc(inventoryEvents.createdAt), asc(inventoryEvents.id));
}

/**
 * Lifecycle and stock facts for the user's medications, archived included:
 * a medication stopped inside the window still belongs in its history.
 */
export async function getMedicationFacts(userId: string, filter?: AnalyticsFilter) {
  return db
    .select({
      id: medications.id,
      name: medications.name,
      colour: medications.colour,
      isArchived: medications.isArchived,
      startedAt: medications.startedAt,
      endedAt: medications.endedAt,
      archivedAt: medications.archivedAt,
      inventoryCount: medications.inventoryCount,
    })
    .from(medications)
    .where(
      and(
        eq(medications.userId, userId),
        ...(filter?.medicationIds && filter.medicationIds.length > 0
          ? [inArray(medications.id, filter.medicationIds)]
          : []),
      ),
    )
    .orderBy(medications.isArchived, medications.sortOrder, medications.name);
}

export type DoseEventRow = Awaited<ReturnType<typeof getDoseEvents>>[number];
export type InventoryEventRow = Awaited<ReturnType<typeof getInventoryEvents>>[number];
export type MedicationFactRow = Awaited<ReturnType<typeof getMedicationFacts>>[number];
