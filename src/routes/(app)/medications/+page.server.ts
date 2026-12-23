import { error, fail } from "@sveltejs/kit";
import { isSupportedTimezone } from "$lib/utils/timezones";
import {
  getActiveMedications,
  getMedicationsWithStats,
  getArchivedMedications,
  swapSortOrder,
} from "$lib/server/medications";
import { medicationMoveSchema, medicationStockPauseSchema } from "$lib/utils/validation";
import {
  pauseAllOutOfStock,
  pauseMedicationForStock,
  resumeMedications,
} from "$lib/server/stock-pause";
import { db } from "$lib/server/db";
import { doseLogs } from "$lib/server/db/schema";
import { eq, and, gte, sql } from "drizzle-orm";
import { getRefillForecast } from "$lib/server/inventory";
import { isoDayKey, shiftDayKey, wallClockToInstant } from "$lib/utils/time";
import type { Actions, PageServerLoad } from "./$types";

const SPARKLINE_DAYS = 14;

export const load: PageServerLoad = async ({ locals }) => {
  const userId = locals.user!.id;
  const timezone = locals.user!.timezone;
  const safeTz = isSupportedTimezone(timezone) ? timezone : "UTC";

  // Both the window and the keys are derived from ONE anchor: today's day
  // key, stepped back in whole calendar days. Subtracting
  // `13 * 86_400_000` from an instant first — even before taking its local
  // midnight — lands a day early inside a one-hour band for the fortnight
  // after a transition, and once the key walk below became exact that error
  // stopped being absorbed by a duplicated key and propagated to the far end:
  // measured across three zones over every hour of 2026, the last bar became
  // TOMORROW (always empty) after an autumn fall-back, and stayed on
  // YESTERDAY after a spring-forward.
  const fromKey = shiftDayKey(isoDayKey(new Date(), safeTz), -(SPARKLINE_DAYS - 1));
  const sparklineFrom = wallClockToInstant(fromKey, "00:00", safeTz);
  const tzExpr = sql.raw(`'${safeTz}'`);

  const [medications, archived, dailyRows, refillForecast] = await Promise.all([
    getMedicationsWithStats(userId),
    getArchivedMedications(userId),
    db
      .select({
        medicationId: doseLogs.medicationId,
        date: sql<string>`date(${doseLogs.takenAt} AT TIME ZONE ${tzExpr})`,
        // Sum doses, not log rows — quantity can be > 1 and the
        // sparkline should reflect total doses per day to be consistent
        // with inventory accounting (CLAUDE.md gotcha).
        count: sql<number>`coalesce(sum(${doseLogs.quantity}), 0)::int`,
      })
      .from(doseLogs)
      .where(
        and(
          eq(doseLogs.userId, userId),
          eq(doseLogs.status, "taken"),
          gte(doseLogs.takenAt, sparklineFrom),
        ),
      )
      .groupBy(doseLogs.medicationId, sql`date(${doseLogs.takenAt} AT TIME ZONE ${tzExpr})`),
    getRefillForecast(userId),
  ]);

  // Sparkline day keys, joined against `date(... AT TIME ZONE ...)` above —
  // a key, not a label, so it stays en-CA and ignores preferences.dateFormat.
  // Stepped as calendar days from the same anchor as the window: a civil day
  // is not always 24 hours, so a fixed 86_400_000 step emitted the transition
  // day twice and dropped today for the fortnight after every fall-back.
  const dayKeys: string[] = [];
  for (let i = 0; i < SPARKLINE_DAYS; i++) {
    dayKeys.push(shiftDayKey(fromKey, i));
  }

  const seriesByMed = new Map<string, Map<string, number>>();
  for (const row of dailyRows) {
    let inner = seriesByMed.get(row.medicationId);
    if (!inner) {
      inner = new Map();
      seriesByMed.set(row.medicationId, inner);
    }
    inner.set(row.date, Number(row.count));
  }

  const refillSeverityByMed = new Map(refillForecast.map((r) => [r.medicationId, r.severity]));

  const enriched = medications.map((m) => {
    const inner = seriesByMed.get(m.id);
    const sparkline = dayKeys.map((k) => inner?.get(k) ?? 0);
    return {
      ...m,
      sparkline,
      refillSeverity: refillSeverityByMed.get(m.id) ?? ("ok" as const),
    };
  });

  return { medications: enriched, archived };
};

export const actions: Actions = {
  reorder: async ({ request, locals }) => {
    // Form actions run BEFORE layout load functions, so the (app) group's
    // auth guard has not executed at this point. Without this check an
    // anonymous POST reaches `locals.user!.id` and 500s.
    if (!locals.user) error(401, "Unauthorized");

    const parsed = medicationMoveSchema.safeParse(Object.fromEntries(await request.formData()));
    if (!parsed.success) return fail(400, { error: "Could not reorder medications." });
    const { medicationId, direction } = parsed.data;

    // Every refusal below is a failure, never a bare return: the page reads
    // a success as "moved" and announces the position, which for a medication
    // archived or deleted in another tab read "moved to position 0 of N".
    // The lean list is enough here; the page's own load re-reads the stats.
    const meds = await getActiveMedications(locals.user.id);
    const idx = meds.findIndex((m) => m.id === medicationId);
    const swapIdx = direction === "up" ? idx - 1 : idx + 1;
    if (idx < 0 || swapIdx < 0 || swapIdx >= meds.length) {
      return fail(409, { error: "That medication can't move that way any more." });
    }

    const moved = await swapSortOrder(locals.user.id, meds[idx].id, meds[swapIdx].id);
    if (!moved) return fail(409, { error: "That medication can't move that way any more." });
  },

  // "Pause until restocked". The dashboard, the medication's own page and
  // this page all post here. Each refusal is a `fail` with `error`, the shape
  // `actionErrorMessage` reads; 409 means the page the user pressed it on was
  // out of date (restocked, archived or already paused elsewhere).
  pause: async ({ request, locals }) => {
    if (!locals.user) error(401, "Unauthorized");
    const parsed = medicationStockPauseSchema.safeParse(
      Object.fromEntries(await request.formData()),
    );
    if (!parsed.success) return fail(400, { error: "Could not pause that medication." });
    const paused = await pauseMedicationForStock(locals.user.id, parsed.data.medicationId);
    if (!paused) {
      return fail(409, { error: "Only a medication with no stock left can be paused." });
    }
    return { stockPause: "paused" as const, count: 1 };
  },
  resume: async ({ request, locals }) => {
    if (!locals.user) error(401, "Unauthorized");
    const parsed = medicationStockPauseSchema.safeParse(
      Object.fromEntries(await request.formData()),
    );
    if (!parsed.success) return fail(400, { error: "Could not resume that medication." });
    // Zero is not a failure: it was resumed already, by a restock or elsewhere.
    const count = await resumeMedications(locals.user.id, parsed.data.medicationId);
    return { stockPause: "resumed" as const, count };
  },
  pauseOutOfStock: async ({ locals }) => {
    if (!locals.user) error(401, "Unauthorized");
    const count = await pauseAllOutOfStock(locals.user.id);
    return { stockPause: "paused" as const, count };
  },
  resumePaused: async ({ locals }) => {
    if (!locals.user) error(401, "Unauthorized");
    const count = await resumeMedications(locals.user.id);
    return { stockPause: "resumed" as const, count };
  },
};
