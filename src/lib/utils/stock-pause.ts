/**
 * "Paused until restocked", written once for TypeScript. The SQL twin is
 * `pausedForStock` in `$lib/server/stock-pause.ts`, which the reminder sweep
 * reads, and `tests/unit/pg/stock-pause.test.ts` holds the two together.
 *
 * No imports: the dashboard composer, the medications card and the Refills
 * card all read it, and two of those are client-reachable.
 */

type Stock = { inventoryCount: number | null };

/**
 * Out of stock: inventory is tracked and none is left. An untracked
 * medication (NULL) is never out of stock, because nothing would ever say it
 * had been restocked.
 */
export function isOutOfStock(med: Stock): boolean {
  return med.inventoryCount !== null && med.inventoryCount <= 0;
}

/**
 * Whether the medication is paused right now: the user paused it AND it is
 * still out of stock. The count is half of the rule on purpose. Six things
 * write `inventoryCount` and not all of them know `pausedAt` exists, so a
 * pause that only ended when a writer cleared the column would outlive a
 * restock made through any writer that forgot. Read this way, stock coming
 * back ends the pause whoever wrote it.
 *
 * `== null`, not `=== null`: a row that reaches a component without the field
 * (an older cached payload, a narrowed projection) is not paused.
 */
export function isPausedForStock(med: Stock & { pausedAt?: Date | string | null }): boolean {
  return med.pausedAt != null && isOutOfStock(med);
}

/**
 * The notice's two lists, in the order the medications arrive. A medication
 * is in at most one: out of stock and not paused, or paused.
 */
export function summariseStockPause<
  M extends Stock & { id: string; name: string; pausedAt?: Date | string | null },
>(
  meds: readonly M[],
): {
  outOfStock: Array<{ medicationId: string; name: string }>;
  paused: Array<{ medicationId: string; name: string }>;
} {
  const outOfStock: Array<{ medicationId: string; name: string }> = [];
  const paused: Array<{ medicationId: string; name: string }> = [];
  for (const med of meds) {
    if (!isOutOfStock(med)) continue;
    (isPausedForStock(med) ? paused : outOfStock).push({ medicationId: med.id, name: med.name });
  }
  return { outOfStock, paused };
}
