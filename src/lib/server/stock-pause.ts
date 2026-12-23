import { and, eq, isNull, isNotNull, sql, type SQL } from "drizzle-orm";
import { dbTx } from "$lib/server/db";
import { medications } from "$lib/server/db/schema";
import { logAudit } from "$lib/server/audit";
import { medicationIdsLockedInOrder } from "$lib/server/medication-lock";

/**
 * "Pause until restocked": every write of `medications.pausedAt`, and the SQL
 * form of the rule that reads it. The TypeScript form is `isPausedForStock`
 * in `$lib/utils/stock-pause.ts`.
 *
 * While paused, a medication has no Due, Earlier or Later rows on the
 * dashboard (`composeDashboardPageData` skips it) and the overdue sweep sends
 * nothing for it (`checkOverdueMedications` filters on `notPausedForStock`).
 * Nothing else changes: low-stock alerts, the Refills card, Quick log and
 * Analytics all carry on, and a dose can still be logged by hand.
 */

type DbTransaction = Parameters<Parameters<typeof dbTx.transaction>[0]>[0];

/** Tracked and none left. The SQL of `isOutOfStock`. */
const outOfStock: SQL = sql`(${medications.inventoryCount} is not null and ${medications.inventoryCount} <= 0)`;

/** The SQL of `isPausedForStock`: paused by the user AND still out of stock. */
export const pausedForStock: SQL = sql`(${medications.pausedAt} is not null and ${outOfStock})`;

/** Its negation, for a sweep's WHERE. Never NULL, so it is safe inside `and(...)`. */
export const notPausedForStock: SQL = sql`not ${pausedForStock}`;

/**
 * The audit diff of a resume. The pause's own instant is in the audit row
 * that recorded it, so this says only that it ended.
 */
const RESUMED = { pausedAt: { from: "paused", to: null } };

/**
 * Pause one medication. A transition, like `archiveMedication`: it matches
 * only an active, out-of-stock medication that is not already paused, and
 * writes its audit row in the same transaction only when a row moved. A
 * second press (a stale tab, a double submit) therefore changes nothing and
 * does not re-stamp `pausedAt`.
 *
 * Returns whether it paused anything. False covers "not yours", "archived",
 * "already paused" and "has stock": the caller tells the user it can't.
 */
export async function pauseMedicationForStock(userId: string, id: string): Promise<boolean> {
  return dbTx.transaction(async (tx) => {
    const now = new Date();
    const moved = await tx
      .update(medications)
      // `updatedAt` moves with every other medication write; `/api/v1/sync`
      // ships the row again with an unchanged payload, which is harmless.
      .set({ pausedAt: now, updatedAt: now })
      .where(
        and(
          eq(medications.id, id),
          eq(medications.userId, userId),
          eq(medications.isArchived, false),
          isNull(medications.pausedAt),
          outOfStock,
        ),
      )
      .returning({ id: medications.id });
    if (moved.length === 0) return false;
    await logAudit(
      userId,
      "medication",
      id,
      "update",
      { pausedAt: { from: null, to: now.toISOString() } },
      tx,
    );
    return true;
  });
}

/**
 * Pause every active medication of the user's that is out of stock and not
 * already paused. Returns how many it paused.
 *
 * The rows are locked in ascending id order (`medicationIdsLockedInOrder`),
 * the order every multi-row medication lock takes, so this cannot deadlock
 * with a history wipe or a reorder.
 */
export async function pauseAllOutOfStock(userId: string): Promise<number> {
  return dbTx.transaction(async (tx) => {
    const now = new Date();
    const moved = await tx
      .update(medications)
      .set({ pausedAt: now, updatedAt: now })
      .where(
        medicationIdsLockedInOrder(
          and(
            eq(medications.userId, userId),
            eq(medications.isArchived, false),
            isNull(medications.pausedAt),
            outOfStock,
          )!,
        ),
      )
      .returning({ id: medications.id });
    for (const row of moved) {
      await logAudit(
        userId,
        "medication",
        row.id,
        "update",
        { pausedAt: { from: null, to: now.toISOString() } },
        tx,
      );
    }
    return moved.length;
  });
}

/**
 * Resume by hand. `id` narrows it to one medication; without it every paused
 * medication of the user's resumes. It clears any set `pausedAt`, including a
 * stale one on a medication that has stock again. Returns how many moved.
 */
export async function resumeMedications(userId: string, id?: string): Promise<number> {
  return dbTx.transaction(async (tx) => {
    const now = new Date();
    const scope = and(
      eq(medications.userId, userId),
      isNotNull(medications.pausedAt),
      id === undefined ? undefined : eq(medications.id, id),
    )!;
    const moved = await tx
      .update(medications)
      .set({ pausedAt: null, updatedAt: now })
      .where(medicationIdsLockedInOrder(scope))
      .returning({ id: medications.id });
    for (const row of moved) {
      await logAudit(userId, "medication", row.id, "update", RESUMED, tx);
    }
    return moved.length;
  });
}

/**
 * End the pause if stock is back. Every writer that can RAISE
 * `inventoryCount` calls this after its count write, inside the same
 * transaction and under the medication lock it already holds: a refill, a
 * manual adjustment, the edit form's absolute count, a deleted dose's credit
 * and a lowered dose quantity's credit. `tests/unit/stock-pause-writers.test.ts`
 * fails when a file writes the count without calling it.
 *
 * The dashboard and the sweep would already treat the medication as running
 * without this, because they read the count too (`pausedForStock`). What this
 * prevents is the stale `pausedAt` it would leave behind: the next time the
 * medication ran out it would be paused again without anyone asking.
 *
 * Turning inventory tracking off (NULL) ends the pause as well. "Until
 * restocked" means nothing for a medication whose stock is not counted.
 */
export async function resumeIfRestocked(
  tx: DbTransaction,
  userId: string,
  medicationId: string,
): Promise<void> {
  const moved = await tx
    .update(medications)
    .set({ pausedAt: null })
    .where(
      and(
        eq(medications.id, medicationId),
        eq(medications.userId, userId),
        isNotNull(medications.pausedAt),
        sql`not ${outOfStock}`,
      ),
    )
    .returning({ id: medications.id });
  if (moved.length > 0) {
    await logAudit(userId, "medication", medicationId, "update", RESUMED, tx);
  }
}
