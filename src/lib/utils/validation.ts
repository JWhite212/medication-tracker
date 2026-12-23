import { z } from "zod";
import { isSupportedTimezone } from "$lib/utils/timezones";
import { MAX_INTERVAL_HOURS } from "$lib/utils/schedule-rate";
import { appearanceImportShape, appearancePayloadShape } from "$lib/appearance/schema";
import {
  EXPORT_FORMATS,
  preferenceFieldTypes,
  preferenceImportShape,
  preferencePayloadShape,
} from "$lib/preferences/schema";
import { isCalendarDay } from "$lib/utils/time";
import { PRESET_IDS } from "$lib/dashboard/presets";

export const registerSchema = z.object({
  email: z.string().email("Invalid email address"),
  password: z.string().min(8, "Password must be at least 8 characters"),
  name: z.string().min(1, "Name is required").max(100),
});

export const loginSchema = z.object({
  email: z.string().email("Invalid email address"),
  password: z.string().min(1, "Password is required"),
});

/**
 * A per-medication override that can also say "inherit the account
 * default".
 *
 * A checkbox cannot express this: `checkboxField` maps a missing field to
 * `false`, so "never configured" and "explicitly muted" would be the same
 * value. The form renders a three-option select, and a select always
 * submits, so absence only happens for an API caller that omitted it —
 * which also means inherit.
 *
 * This is also the `/api/v1` upsert door, and it must accept its own
 * window: `serializeMedication` emits `true` / `false` / `null` for these
 * fields (see `serialize.ts`), not the form's strings. Zod's `.default()`
 * only substitutes for `undefined`, never for `null` — so without the
 * `z.boolean()` / `z.null()` arms below, a client that reads a medication
 * and writes it straight back has its whole upsert rejected over a field
 * it never touched. `null` and omission both mean "inherit", same as the
 * form's `"inherit"` string.
 */
const triStateField = z
  .union([z.enum(["inherit", "on", "off"]), z.boolean(), z.null()])
  .default("inherit")
  .transform((v) => {
    if (v === "inherit" || v === null) return null;
    if (v === "on") return true;
    if (v === "off") return false;
    return v;
  });

export const MIN_REPEAT_MINUTES = 1;
export const MAX_REPEAT_MINUTES = 1440;
export const MAX_OFFSET_MINUTES = 720;
export const MAX_NAG_REPEATS = 10;

/**
 * Minutes, where an empty string means "not set" rather than zero.
 *
 * `z.coerce.number()` coerces "" to 0, which is the trap that already
 * mis-stores inventoryAlertThreshold. For a repeat interval the two are
 * emphatically different: null is "do not repeat" and 0 is an interval
 * of zero minutes.
 *
 * `.default(null)` is what lets an API caller leave the key out. A
 * `z.undefined()` arm in the union is not enough: once a transform follows
 * it, Zod 4.6 treats the key as required and rejects the whole medication.
 */
const optionalMinutesField = z
  .union([z.string(), z.number(), z.null()])
  .default(null)
  .transform((v) => {
    if (v === null) return null;
    const s = typeof v === "number" ? String(v) : v.trim();
    return s === "" ? null : Number(s);
  })
  .pipe(z.union([z.null(), z.number().int().min(MIN_REPEAT_MINUTES).max(MAX_REPEAT_MINUTES)]));

/**
 * The one bound on a stock count, wherever it enters: the medication form
 * and `/api/v1` (`inventoryCount`, `inventoryAlertThreshold`, `refill`,
 * `adjust_inventory`) and the backup import (the same two medication
 * fields, and an inventory event's counts and change). It is the `integer`
 * column's own maximum, so the doors refuse only what the database could
 * never store, and the import accepts everything the doors can write.
 *
 * The import used to cap these at 1,000,000 while the doors had no cap at
 * all, so an account holding 2,000,000 could export a backup its own
 * restore refused outright: medications are validated as a whole, so one
 * out-of-range count failed the entire file.
 */
export const INVENTORY_COUNT_MAX = 2_147_483_647;

/**
 * A non-negative integer count, where `null`, `undefined`, and an empty
 * string all mean "not tracked" rather than zero.
 *
 * Same trap `optionalMinutesField` above exists to avoid, on a field
 * where it's worse: `z.coerce.number()` runs `Number(null)` / `Number("")`,
 * both `0`, so "I don't track inventory for this medication" silently
 * became "0 doses left, alert threshold 0" — and the low-inventory
 * sweep's predicate (`inventoryCount <= inventoryAlertThreshold`) treats
 * `0 <= 0` as true, so an untracked medication started firing low-stock
 * alerts it should never fire. `""` is reachable from the web form (a
 * cleared number input submits it), not just from an API client sending
 * `null`.
 *
 * `.optional()` at the end (not just `.union([..., z.undefined()])` at
 * the start) matters: without it, this key would become *required* in
 * `MedicationInput` — a caller omitting the field entirely would fail
 * type-checking, not just validation.
 */
const optionalCountField = z
  .union([z.string(), z.number(), z.null(), z.undefined()])
  .transform((v) => {
    if (v === undefined || v === null) return null;
    const s = typeof v === "number" ? String(v) : v.trim();
    return s === "" ? null : Number(s);
  })
  .pipe(z.union([z.null(), z.number().int().min(0).max(INVENTORY_COUNT_MAX)]))
  .optional();

export const medicationSchema = z.object({
  name: z.string().min(1, "Name is required").max(200),
  dosageAmount: z.string().regex(/^\d+(\.\d+)?$/, "Must be a number"),
  dosageUnit: z.string().min(1, "Unit is required").max(20),
  form: z.enum([
    "tablet",
    "capsule",
    "liquid",
    "softgel",
    "patch",
    "injection",
    "inhaler",
    "drops",
    "cream",
    "other",
  ]),
  category: z.enum(["prescription", "otc", "supplement"]),
  colour: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex colour"),
  // `null` must parse alongside `""` and omission: serializeMedication
  // emits `null` for an unset colour, and a client that reads a
  // medication and writes it straight back must not have its whole
  // upsert rejected over a field it never touched. The trailing
  // `.optional()` keeps this key optional in `MedicationInput` — without
  // it, adding `.transform()` would make the key *required*, breaking
  // every caller that omits it (as most do today).
  colourSecondary: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v ? v : null))
    .optional(),
  pattern: z
    .enum(["solid", "split", "gradient", "stripes", "h-stripes", "dots", "checkerboard", "radial"])
    .default("solid"),
  scheduleType: z.enum(["scheduled", "as_needed"]).default("scheduled"),
  // Same "accept null, stay optional" reasoning as colourSecondary above.
  notes: z
    .string()
    .max(1000)
    .nullable()
    .optional()
    .transform((v) => v ?? null)
    .optional(),
  // Same "accept null, stay optional" reasoning as colourSecondary above.
  scheduleIntervalHours: z
    .string()
    .regex(/^\d+(\.\d+)?$/)
    .nullable()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v ? v : null))
    .optional(),
  inventoryCount: optionalCountField,
  inventoryAlertThreshold: optionalCountField,
  // The kill switch defaults to ON: a medication the user never
  // configured should behave exactly as it did before this feature.
  // Also accepts a real boolean (see `triStateField` above) so this
  // door round-trips `serializeMedication`'s output for /api/v1 clients.
  // `.default()` rather than a `z.undefined()` arm, for the reason given on
  // `optionalMinutesField`.
  notificationsEnabled: z
    .union([z.literal("on"), z.literal("off"), z.boolean()])
    .default("on")
    .transform((v) => v !== "off" && v !== false),
  notifyOverdueEmail: triStateField,
  notifyOverduePush: triStateField,
  notifyLowInventoryEmail: triStateField,
  notifyLowInventoryPush: triStateField,
  notifyOffsetMinutes: z.coerce.number().int().min(0).max(MAX_OFFSET_MINUTES).default(0),
  notifyRepeatEveryMinutes: optionalMinutesField,
  notifyMaxRepeats: z.coerce.number().int().min(0).max(MAX_NAG_REPEATS).default(3),
});

const sideEffectsField = z
  .string()
  .optional()
  .transform((val) => {
    if (!val) return undefined;
    try {
      return JSON.parse(val) as Array<{ name: string; severity: string }>;
    } catch {
      return undefined;
    }
  })
  .pipe(
    z
      .array(
        z.object({
          name: z.string().min(1).max(100),
          severity: z.enum(["mild", "moderate", "severe"]),
        }),
      )
      .max(20)
      .optional(),
  );

export const doseLogSchema = z
  .object({
    medicationId: z.string().min(1),
    // Same ceiling as every other dose door (edit, /api/v1): a dose this
    // door accepted but the edit dialog refused could not even have its note
    // changed until its quantity was lowered.
    quantity: z.coerce.number().int().min(1).max(10).default(1),
    takenAt: z.string().datetime().optional(),
    // Log now: the ISO instant of the row the button sat on. The server
    // re-derives where a dose logged now would land and refuses unless it is
    // still this row (`logDoseForSlot`). Millisecond-exact, like `takenAt`.
    forSlot: z.string().datetime().optional(),
    notes: z.string().max(500).optional(),
    sideEffects: sideEffectsField,
  })
  // Two different writes: `takenAt` records the slot's own instant, `forSlot`
  // records now against a proven slot. Both at once is a client bug, not a
  // choice. The path puts the message in `fieldErrors`, which is all the
  // dashboard action returns.
  .refine((d) => !(d.takenAt && d.forSlot), {
    message: "Send takenAt or forSlot, not both",
    path: ["forSlot"],
  });

/**
 * The dashboard's Skip.
 *
 * - `forSlot`: the row's own slot instant (`expectedTime`), posted verbatim.
 *   The server re-derives the row's Skip under the medication lock and writes
 *   the skip at ITS `min(slot, now)` (`skipDoseForSlot`). The page no longer
 *   chooses the instant.
 * - `takenAt` alone: a page loaded before `forSlot` shipped, which posted the
 *   row's render-time `skipAt`. Accepted for one release, and only where that
 *   instant is still a slot whose row offers Skip (spec D9).
 * - Neither: skip at now, the legacy door.
 */
export const doseSkipSchema = z
  .object({
    medicationId: z.string().min(1),
    takenAt: z.string().datetime().optional(),
    forSlot: z.string().datetime().optional(),
  })
  // Mirrors doseLogSchema: two different requests, never both. The path puts
  // the message in `fieldErrors`, which is all the dashboard action returns.
  .refine((d) => !(d.takenAt && d.forSlot), {
    message: "Send takenAt or forSlot, not both",
    path: ["forSlot"],
  });

/**
 * Every dose delete and restore names its dose by id. `max(64)` bounds a
 * hand-edited field the same way the import door bounds ids. Real ids are
 * 24-character cuid2s.
 */
export const doseIdSchema = z.object({ doseId: z.string().min(1).max(64) });

/**
 * The dashboard's and /log's delete. `forUndo=1` marks the delete behind a
 * CREATE's Undo. Nobody can undo that one in turn, so it skips the trash and
 * answers without a restore handle (spec D8). Only the literal "1" is
 * accepted, so a stray value is a 400 rather than a silent choice between the
 * two kinds of delete.
 */
export const doseDeleteSchema = doseIdSchema.extend({ forUndo: z.literal("1").optional() });

/**
 * A delete's Undo. `deletedAt` is the ISO instant the delete returned, posted
 * back verbatim. The restore matches the trash row on `(doseId, deletedAt)` to
 * the millisecond, so an out-of-date Undo can never reverse a newer delete of
 * the same dose (spec D6).
 */
export const doseRestoreSchema = doseIdSchema.extend({ deletedAt: z.string().datetime() });

/**
 * The shape a `<input type="datetime-local">` submits: `YYYY-MM-DDTHH:mm`,
 * optionally with seconds. Browsers add the seconds field only when the
 * control has a sub-minute `step`, so both forms have to be accepted.
 *
 * `z.string().datetime()` is the wrong tool here and is why this field was
 * left as a bare `z.string().min(1)` for so long: it demands a timezone
 * offset, which is exactly what datetime-local does not carry. Under the old
 * check `takenAt=x` passed, the parser threw on it, and a hand-edited form
 * field returned a 500 where it should have returned a field error.
 */
const DATETIME_LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Shape AND calendar, because shape alone is not enough on a write path.
 *
 * `2026-02-31T10:00` matches the pattern, and `Date` NORMALISES it to 3 March
 * rather than rejecting it — so a shape-only check would silently store a
 * dose on a day the user did not name. EVERY time field is bounded for the
 * same reason: `25`, `08:60` and `10:00:99` all match the digits, and all
 * three roll forward rather than failing. Seconds were the one field this
 * originally missed, so `10:00:99` was persisted as `10:01:39`.
 *
 * This is the same round-trip `import/csv.ts` has always done on its date
 * cell, and it now shares that implementation (`isCalendarDay` in
 * `utils/time.ts`) rather than restating it.
 */
function isDateTimeLocal(value: string): boolean {
  const match = DATETIME_LOCAL_RE.exec(value);
  if (!match) return false;

  const [, year, month, day, hour, minute, second] = match;
  if (Number(hour) > 23 || Number(minute) > 59) return false;
  if (second !== undefined && Number(second) > 59) return false;

  return isCalendarDay(Number(year), Number(month), Number(day));
}

export const doseEditSchema = z.object({
  doseId: z.string().min(1),
  takenAt: z.string().refine(isDateTimeLocal, "Enter a valid date and time"),
  // The instant the form rendered, echoed back so an UNCHANGED save keeps
  // it. A datetime-local value cannot say which of two instants it names on
  // a fall-back day — see `resolveEditedInstant`. Optional, because a client
  // that omits it simply gets the normal resolution.
  originalTakenAt: z.string().datetime().optional(),
  quantity: z.coerce.number().int().min(1).max(10),
  notes: z.string().max(500).optional(),
  sideEffects: sideEffectsField,
});

export const settingsSchema = z.object({
  name: z.string().min(1).max(100),
  timezone: z.string().refine(isSupportedTimezone, "Invalid timezone"),
});

export const passwordChangeSchema = z
  .object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(8),
    confirmPassword: z.string().min(8),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

// HTML form checkboxes only submit when checked, so each field
// accepts an optional "on" string and transforms to a boolean. Used by
// the notification schema and the import page's section toggles; the
// appearance doors take a required "on" | "off" pair instead, because a
// per-field action cannot tell an absent checkbox apart from a mistyped
// field name.
const checkboxField = z
  .string()
  .optional()
  .transform((v) => v === "on");

export const notificationSchema = z.object({
  overdueEmailReminders: checkboxField,
  overduePushReminders: checkboxField,
  lowInventoryEmailAlerts: checkboxField,
  lowInventoryPushAlerts: checkboxField,
});

// Arity 1 for exportFormat: required, because a select always submits. The
// option list is the substrate's, so the form door cannot offer a value the
// API doors would reject.
export const dataSchema = z.object({
  exportFormat: z.enum(EXPORT_FORMATS),
});

/** A layout flag's form value: each button posts its explicit value, so absence is never "off". */
const onOffField = z.enum(["on", "off"]).transform((v) => v === "on");

/**
 * Arity 1 for the dashboard layout and the time-since threshold: one
 * `strictObject` per action, each with exactly one REQUIRED key, the same
 * contract as `appearanceFieldSchemas`. A mistyped or extra field is a 400,
 * and an empty post never writes a default over the user's setting.
 *
 * Every value domain comes from `preferenceFieldTypes`, so the form door
 * accepts exactly what `/api/v1` and import accept — only the INPUT type
 * differs (a form posts strings).
 */
export const dashboardSettingsFieldSchemas = {
  // "default" means "use the product's order for this account" (null). Any
  // other value is a comma-separated id list, piped into the shared domain,
  // so unknown ids, "due", "header" and duplicates are 400s here too.
  dashboardSectionOrder: z.strictObject({
    dashboardSectionOrder: z
      .string()
      .max(128)
      .transform((v) => (v === "default" ? null : v.split(",")))
      .pipe(preferenceFieldTypes.dashboardSectionOrder),
  }),
  dashboardShowLater: z.strictObject({ dashboardShowLater: onOffField }),
  dashboardShowQuickLog: z.strictObject({ dashboardShowQuickLog: onOffField }),
  dashboardShowRefills: z.strictObject({ dashboardShowRefills: onOffField }),
  // The whole 24..168 range, not only the presets, so a value set elsewhere
  // (the Mac app's 60) can be posted back unchanged. The regex keeps "4.5",
  // "1e2" and "" from reaching Number(); the domain does the bounds.
  timeSinceDaysFromHours: z.strictObject({
    timeSinceDaysFromHours: z
      .string()
      .regex(/^\d{1,3}$/)
      .transform(Number)
      .pipe(preferenceFieldTypes.timeSinceDaysFromHours),
  }),
  // Enums post as plain strings, so no transform: the domain does the work.
  dashboardLaterMode: z.strictObject({
    dashboardLaterMode: preferenceFieldTypes.dashboardLaterMode,
  }),
  dashboardDoneTime: z.strictObject({ dashboardDoneTime: preferenceFieldTypes.dashboardDoneTime }),
};

/**
 * The dashboard's presets. The client posts only the id, never the patch, so
 * this door cannot be used to write an arbitrary multi-key blob. `PRESET_IDS`
 * comes from the zod-free presets module, which owns the ids.
 */
export const applyPresetSchema = z.strictObject({ preset: z.enum(PRESET_IDS) });

export const logFilterSchema = z.object({
  status: z.enum(["any", "taken", "skipped", "missed"]).default("any"),
  // z.coerce.boolean() runs Boolean(value), which mis-parses the string
  // "false" as true. z.stringbool() correctly handles "true"/"false"/
  // "1"/"0" coming from query strings.
  withSideEffects: z.stringbool().default(false),
  q: z.string().trim().max(100).optional(),
});

/**
 * Push services web-push can deliver to, matched on the PARSED hostname.
 *
 * A raw `startsWith` on the endpoint string used to stand here, and it was
 * wrong in both directions. It accepted look-alikes — the host of
 * `https://fcm.googleapis.com.evil.example/x` is `fcm.googleapis.com.evil.example`,
 * and in `https://fcm.googleapis.com@127.0.0.1/x` the allowlisted name is only
 * userinfo — so a signed-in user could make every reminder tick POST to a host
 * of their choosing. And it rejected real Windows endpoints, which WNS hands
 * out on per-region subdomains (`https://wns2-par02p.notify.windows.com/w/…`),
 * so Edge on Windows could never subscribe.
 *
 * `subdomains: true` also matches any `*.<host>`, on a dot boundary, so
 * `evilnotify.windows.com` does not match `notify.windows.com`.
 */
const ALLOWED_PUSH_HOSTS: readonly { host: string; subdomains: boolean }[] = [
  { host: "fcm.googleapis.com", subdomains: false },
  { host: "updates.push.services.mozilla.com", subdomains: false },
  { host: "web.push.apple.com", subdomains: false },
  { host: "notify.windows.com", subdomains: true },
];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  // A non-default port, or credentials, means the request is not going to the
  // push service as published, whatever the hostname says. `URL` folds an
  // explicit `:443` to "" for https, so only a non-standard port is refused.
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
    return false;
  }
  const hostname = url.hostname.toLowerCase();
  return ALLOWED_PUSH_HOSTS.some(
    ({ host, subdomains }) => hostname === host || (subdomains && hostname.endsWith(`.${host}`)),
  );
}

export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(2048).refine(isAllowedPushEndpoint, {
    message: "Endpoint must be a recognized push service",
  }),
  keys: z.object({
    p256dh: z.string().min(1).max(256),
    auth: z.string().min(1).max(64),
  }),
});

export type MedicationInput = z.infer<typeof medicationSchema>;

export const scheduleRowSchema = z.discriminatedUnion("scheduleKind", [
  z.object({
    scheduleKind: z.literal("interval"),
    intervalHours: z.coerce.number().positive().max(MAX_INTERVAL_HOURS),
  }),
  z.object({
    scheduleKind: z.literal("fixed_time"),
    timeOfDay: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Must be HH:mm (00:00–23:59)"),
    daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7).nullable().optional(),
  }),
  z.object({
    scheduleKind: z.literal("prn"),
  }),
]);

export const schedulesSchema = z.array(scheduleRowSchema).min(1).max(20);

export type ScheduleInput = z.infer<typeof scheduleRowSchema>;

// JSON-native command payload schemas for POST /api/v1/commands. These
// mirror the form-oriented schemas above (doseLogSchema, sideEffectsField)
// but accept real JSON types directly — no checkbox "on"/"off" strings, no
// JSON-string transforms — since command payloads arrive as parsed JSON,
// not multipart form fields.
export const sideEffectJson = z.object({
  name: z.string().min(1).max(100),
  severity: z.enum(["mild", "moderate", "severe"]),
});

export const logDosePayload = z.object({
  medicationId: z.string(),
  quantity: z.number().int().min(1).max(10).default(1),
  takenAt: z.string().datetime().optional(),
  notes: z.string().max(500).optional(),
  sideEffects: z.array(sideEffectJson).max(20).optional(),
});

export const skipDosePayload = z.object({ medicationId: z.string() });

export const editDosePayload = z.object({
  doseId: z.string(),
  takenAt: z.string().datetime().optional(),
  quantity: z.number().int().min(1).max(10).optional(),
  notes: z.string().max(500).optional(),
  sideEffects: z.array(sideEffectJson).max(20).nullable().optional(),
});

export const deleteDosePayload = z.object({ doseId: z.string() });

export const refillPayload = z.object({
  medicationId: z.string(),
  quantity: z.number().int().positive().max(INVENTORY_COUNT_MAX),
  note: z.string().max(200).nullable().optional(),
});

export const adjustInventoryPayload = z.object({
  medicationId: z.string(),
  newCount: z.number().int().min(0).max(INVENTORY_COUNT_MAX),
  note: z.string().max(200).nullable().optional(),
});

export const upsertMedicationPayload = z.object({
  id: z.string().optional(),
  medication: medicationSchema,
  schedules: schedulesSchema,
});

export const archivePayload = z.object({ medicationId: z.string() });

export const reorderPayload = z.object({ medId1: z.string(), medId2: z.string() });

/** The /medications ↑/↓ form. `direction` is closed: an unknown value used to
 * fall through to "down" and move the medication. */
export const medicationMoveSchema = z.object({
  medicationId: z.string().min(1),
  direction: z.enum(["up", "down"]),
});

/** The per-medication "pause until restocked" and "resume" forms. */
export const medicationStockPauseSchema = z.object({
  medicationId: z.string().min(1),
});

export const updatePreferencesPayload = z.object({
  // Both halves are derived, so no preference is restated at this door and
  // none can be left behind: the six appearance options come from the
  // registry-derived shape, the other fourteen from the preference substrate.
  // Between them the two `satisfies` clauses cover every mutable column.
  ...appearancePayloadShape,
  ...preferencePayloadShape,
});

// ---------------------------------------------------------------------------
// Data import
// ---------------------------------------------------------------------------
// Schemas for the `version: 1` account backup produced by
// /api/v1/export/full and /api/export/full. This is the widest
// untrusted-input surface in the app: the file is user-supplied, may
// come from another account, and may be hand-edited. Rules:
//
//   * Unknown keys are STRIPPED, not rejected, so a future `version: 2`
//     export still parses for the fields we understand.
//   * Identity and credential fields (id, userId, email, passwordHash,
//     totpSecret, ...) are deliberately absent from these schemas —
//     what isn't parsed can't be written. `id` survives only as a
//     within-file reference (see `sourceId` in server/import/types.ts).
//   * Cosmetic fields fall back to a default rather than failing the
//     whole import; data-bearing fields are strict.
//   * Every array is capped so a hostile file can't exhaust memory
//     after the byte-size check.

export const IMPORT_MAX_MEDICATIONS = 1000;
export const IMPORT_MAX_SCHEDULES_PER_MED = 20;
export const IMPORT_MAX_DOSE_LOGS = 50_000;
export const IMPORT_MAX_INVENTORY_EVENTS = 50_000;

/** Upload ceiling. Vercel's own limit is ~4.5 MB; stay under it so the
 * rejection is ours (a clear message) rather than a platform 413. */
export const IMPORT_MAX_BYTES = 4 * 1024 * 1024;

export const MIN_IMPORT_TIME = Date.UTC(1900, 0, 1);
/**
 * How far ahead a timestamp may sit. Generous on purpose, and imports are now
 * the only lenient door: the dashboard refuses a future Took it at, and the
 * edit dialog and `/api/v1`'s `log_dose` and `edit_dose` refuse a `takenAt`
 * more than `FUTURE_TAKEN_AT_GRACE_MS` ahead (utils/future-taken-at.ts). But
 * the edit dialog and the API both accepted any time until recently, so an
 * existing backup can already hold future rows, and refusing them here would
 * make the app's own export unimportable. Still bounded, so a dose dated 2099
 * can't stretch every future analytics range.
 */
export const IMPORT_FUTURE_SKEW_MS = 365 * 24 * 60 * 60 * 1000;

export function isImportableTime(time: number): boolean {
  return (
    Number.isFinite(time) && time >= MIN_IMPORT_TIME && time <= Date.now() + IMPORT_FUTURE_SKEW_MS
  );
}

const importDate = z
  .string()
  .max(64)
  .transform((value, ctx) => {
    const parsed = new Date(value);
    if (!isImportableTime(parsed.getTime())) {
      ctx.addIssue({
        code: "custom",
        message: Number.isFinite(parsed.getTime())
          ? "Timestamp outside the supported range"
          : "Invalid timestamp",
      });
      return z.NEVER;
    }
    return parsed;
  });

const nullableImportDate = importDate.nullable().optional().default(null);

/** Drizzle `numeric` columns arrive as strings and must stay strings —
 * coercing to number changes the shape on re-export. */
const numericString = z
  .string()
  .max(32)
  .regex(/^\d+(\.\d+)?$/, "Must be a number");

const importScheduleSchema = z.object({
  scheduleKind: z.enum(["fixed_time", "interval", "prn"]),
  timeOfDay: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .optional()
    .default(null),
  intervalHours: numericString.nullable().optional().default(null),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7).nullable().optional().default(null),
  sortOrder: z.number().int().min(0).max(10_000).catch(0),
  effectiveFrom: nullableImportDate,
  effectiveTo: nullableImportDate,
});

const importMedicationSchema = z.object({
  id: z.string().max(64).nullable().optional().default(null),
  name: z.string().min(1).max(200),
  dosageAmount: numericString,
  dosageUnit: z.string().min(1).max(20),
  form: z
    .enum([
      "tablet",
      "capsule",
      "liquid",
      "softgel",
      "patch",
      "injection",
      "inhaler",
      "drops",
      "cream",
      "other",
    ])
    .catch("other"),
  category: z.enum(["prescription", "otc", "supplement"]).catch("otc"),
  colour: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .catch("#6366f1"),
  colourSecondary: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional()
    .default(null)
    .catch(null),
  pattern: z
    .enum(["solid", "split", "gradient", "stripes", "h-stripes", "dots", "checkerboard", "radial"])
    .catch("solid"),
  notes: z.string().max(1000).nullable().optional().default(null),
  scheduleType: z.enum(["scheduled", "as_needed"]).catch("scheduled"),
  scheduleIntervalHours: numericString.nullable().optional().default(null),
  inventoryCount: z
    .number()
    .int()
    .min(0)
    .max(INVENTORY_COUNT_MAX)
    .nullable()
    .optional()
    .default(null),
  inventoryAlertThreshold: z
    .number()
    .int()
    .min(0)
    .max(INVENTORY_COUNT_MAX)
    .nullable()
    .optional()
    .default(null),
  sortOrder: z.number().int().min(0).max(10_000).catch(0),
  isArchived: z.boolean().catch(false),
  archivedAt: nullableImportDate,
  startedAt: nullableImportDate,
  endedAt: nullableImportDate,
  // An older backup predates this feature and simply won't have these
  // keys — `optional()` with no `.default()` lets that parse, and
  // apply.ts supplies the "inherit" / "enabled" defaults at insert time.
  notificationsEnabled: z.boolean().optional(),
  notifyOverdueEmail: z.boolean().nullable().optional(),
  notifyOverduePush: z.boolean().nullable().optional(),
  notifyLowInventoryEmail: z.boolean().nullable().optional(),
  notifyLowInventoryPush: z.boolean().nullable().optional(),
  // Same "predates the feature" reasoning as the five fields above — no
  // `.default()`, so an older backup without these keys still parses,
  // and apply.ts supplies the column defaults (0 / null / 3) at insert
  // time.
  notifyOffsetMinutes: z.number().int().min(0).max(MAX_OFFSET_MINUTES).optional(),
  notifyRepeatEveryMinutes: z
    .number()
    .int()
    .min(MIN_REPEAT_MINUTES)
    .max(MAX_REPEAT_MINUTES)
    .nullable()
    .optional(),
  notifyMaxRepeats: z.number().int().min(0).max(MAX_NAG_REPEATS).optional(),
  schedules: z.array(importScheduleSchema).max(IMPORT_MAX_SCHEDULES_PER_MED).optional().default([]),
});

export const importDoseLogSchema = z.object({
  // The dose's own id, kept only so two distinct rows that happen to share
  // a medication, instant, status and quantity stay two rows (see
  // `ImportDose.sourceId`). A missing or malformed id degrades to content
  // dedupe rather than costing the row.
  id: z.string().max(64).nullable().optional().default(null).catch(null),
  medicationId: z.string().max(64),
  quantity: z.number().int().min(1).max(1000).catch(1),
  takenAt: importDate,
  loggedAt: nullableImportDate,
  notes: z.string().max(500).nullable().optional().default(null),
  sideEffects: z.array(sideEffectJson).max(20).nullable().optional().default(null),
  status: z.enum(["taken", "skipped", "missed"]).catch("taken"),
});

export const importInventoryEventSchema = z.object({
  medicationId: z.string().max(64),
  eventType: z.enum([
    "dose_taken",
    "dose_deleted",
    "dose_restored",
    "dose_quantity_updated",
    "manual_adjustment",
    "refill",
    "correction",
  ]),
  quantityChange: z.number().int().min(-INVENTORY_COUNT_MAX).max(INVENTORY_COUNT_MAX),
  previousCount: z
    .number()
    .int()
    .min(0)
    .max(INVENTORY_COUNT_MAX)
    .nullable()
    .optional()
    .default(null),
  newCount: z.number().int().min(0).max(INVENTORY_COUNT_MAX).nullable().optional().default(null),
  note: z.string().max(200).nullable().optional().default(null),
  createdAt: importDate,
});

const IMPORT_PROFILE_NAME_MAX = 100;

/** Only `name` and `timezone` are read. Email, 2FA state and verification
 * flags are intentionally not modelled — importing them would let a file
 * rewrite the importer's identity.
 *
 * `name` takes whatever a sign-up door can store, not just what the
 * settings form accepts: Apple sign-in keeps an empty `fullName` and OAuth
 * keeps a provider display name of any length, and the export writes
 * `users.name` back out unchanged. It is trimmed and clamped to the
 * settings bound, and a name that ends up empty (or is not a string)
 * becomes `null`, which leaves the importer's own name in place. A name
 * outside the settings bound used to fail the envelope, which refused the
 * whole file — every medication and dose — even with the profile section
 * turned off. The timezone stays strict: an unknown zone would reach
 * every `Intl` call the account makes. */
const importProfileSchema = z.object({
  name: z
    .string()
    .transform((value) => value.trim().slice(0, IMPORT_PROFILE_NAME_MAX).trim() || null)
    .nullable()
    .optional()
    .catch(null)
    .transform((value) => value ?? null),
  timezone: z.string().refine(isSupportedTimezone, "Invalid timezone"),
});

const importPreferencesSchema = z.object({
  ...appearanceImportShape,
  ...preferenceImportShape,
});

export const IMPORT_SUPPORTED_VERSION = 1;

export const backupEnvelopeSchema = z.object({
  version: z.literal(IMPORT_SUPPORTED_VERSION),
  exportedAt: importDate.nullable().optional().default(null),
  profile: importProfileSchema.nullable().optional().default(null),
  preferences: importPreferencesSchema.nullable().optional().default(null),
  // Medications are validated strictly: they're few, they're structural,
  // and dropping one would silently orphan all of its dose history.
  medications: z.array(importMedicationSchema).max(IMPORT_MAX_MEDICATIONS).optional().default([]),
  // Dose and inventory rows are only bounded and shape-checked here, then
  // validated one at a time in server/import/backup.ts. A single bad row
  // in a 5000-dose backup must not make the whole file unimportable — it
  // is skipped and counted instead.
  doseLogs: z.array(z.unknown()).max(IMPORT_MAX_DOSE_LOGS).optional().default([]),
  inventoryEvents: z.array(z.unknown()).max(IMPORT_MAX_INVENTORY_EVENTS).optional().default([]),
  // auditLogs is deliberately NOT modelled. Replaying a file's audit
  // rows would fabricate a tamper-evident history; import writes one
  // `data_import` row of its own instead.
});

/** Form fields for the import page. Checkboxes follow the existing
 * "only submits when checked" convention. */
export const importOptionsSchema = z.object({
  mode: z.enum(["merge", "replace"]).default("merge"),
  sectionInventory: checkboxField,
  sectionPreferences: checkboxField,
  sectionProfile: checkboxField,
});

/** User decisions for CSV medication names with no match in the account.
 * Keyed by the normalised (lowercased, trimmed) name. */
export const nameMappingSchema = z.record(
  z.string().min(1).max(200),
  z.discriminatedUnion("action", [
    z.object({ action: z.literal("create") }),
    z.object({ action: z.literal("map"), medicationId: z.string().min(1).max(64) }),
    z.object({ action: z.literal("skip") }),
  ]),
);

/**
 * The proof a destructive `/api/v1` command carries.
 *
 * Minted by `POST /api/v1/auth/reauth` against the account password and
 * redeemed single-use by `requireRecentReauth`. The browser doors take the
 * password inline instead; this is the same gate over a different transport.
 */
export const reauthTokenPayload = z.object({ reauthToken: z.string().min(1) });
