import {
  pgTable,
  text,
  boolean,
  timestamp,
  numeric,
  integer,
  bigint,
  jsonb,
  index,
  primaryKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { DashboardSectionId } from "$lib/dashboard/layout";
import type { DashboardLaterMode, DoneTimeDisplay } from "$lib/preferences/domains";

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash"),
  avatarUrl: text("avatar_url"),
  timezone: text("timezone").notNull().default("UTC"),
  totpSecret: text("totp_secret"),
  // Highest TOTP step ever accepted for this user. Replay guard:
  // a code can only be consumed if its step strictly exceeds this
  // value (RFC 6238 §5.2). Null = no TOTP code has been consumed yet.
  totpLastCounter: bigint("totp_last_counter", { mode: "number" }),
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
  emailVerified: boolean("email_verified").notNull().default(false),
  // Bumped whenever a mutation affecting this user's synced entities
  // occurs outside the normal per-row updatedAt tracking (e.g. a
  // destructive server-side operation). Native clients compare this
  // against their last-synced epoch to decide whether a full resync
  // is required instead of a delta sync.
  syncEpoch: integer("sync_epoch").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // When this session's holder last proved who they are: stamped by every
    // `lucia.createSession`, and read by `checkDestructiveGuard` to require a
    // recent sign-in from an account with no password. Nullable with NO
    // default on purpose: production applies schema with `drizzle-kit push`,
    // and a `now()` default would fill every pre-existing row with the deploy
    // instant, so every live session (stolen ones included) would briefly
    // count as freshly signed in. NULL means "not recent".
    authenticatedAt: timestamp("authenticated_at", { withTimezone: true }),
  },
  (table) => [index("sessions_user_id_idx").on(table.userId)],
);

export const oauthAccounts = pgTable(
  "oauth_accounts",
  {
    provider: text("provider").notNull(),
    providerUserId: text("provider_user_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.providerUserId] }),
    index("oauth_accounts_user_idx").on(table.userId),
  ],
);

export const medications = pgTable(
  "medications",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    dosageAmount: numeric("dosage_amount").notNull(),
    dosageUnit: text("dosage_unit").notNull(),
    form: text("form").notNull(),
    category: text("category").notNull(),
    colour: text("colour").notNull(),
    colourSecondary: text("colour_secondary"),
    pattern: text("pattern").notNull().default("solid"),
    notes: text("notes"),
    // DEPRECATED — read from `medication_schedules` instead. Will be
    // removed in a follow-up after one prod cycle.
    scheduleType: text("schedule_type").notNull().default("scheduled"),
    // DEPRECATED — read from `medication_schedules` instead.
    scheduleIntervalHours: numeric("schedule_interval_hours"),
    inventoryCount: integer("inventory_count"),
    inventoryAlertThreshold: integer("inventory_alert_threshold"),
    // Identity of the CURRENT open low-inventory episode, and the only
    // thing that re-arms a low-stock alert.
    //
    // NULL means no open episode — stock is healthy, inventory tracking is
    // off, or the medication has never alerted. The low-inventory sweep sets
    // it on the tick that first alerts and clears it the moment the count
    // recovers strictly above the threshold. It supplies the dedupe key's
    // episode component and nothing else: "have we already sent?" is still
    // answered solely by `reminder_events`.
    //
    // It exists because the dedupe key used to embed `inventoryCount`, which
    // made every distinct count its own alert — a threshold of 10 sent
    // eleven — and then suppressed the SAME count for 90 days, so a user who
    // refilled and ran low again heard nothing. A column rather than a
    // ledger anchor because three writers of `inventoryCount`
    // (`updateMedicationWithSchedules`, `createMedicationWithSchedules` and
    // `import/apply.ts`) append no inventory event at all, so a user who
    // "refills" by typing a new number into the edit form must still re-arm.
    lowInventoryEpisodeAt: timestamp("low_inventory_episode_at", { withTimezone: true }),
    // "Paused until restocked": when the user paused this medication for
    // being out of stock, or NULL.
    //
    // The column alone never decides anything. A medication is paused only
    // while this is set AND `inventoryCount` is 0 (`isPausedForStock` in
    // `utils/stock-pause.ts`, `pausedForStock` in `server/stock-pause.ts`), so
    // any write that puts stock back ends the pause on the dashboard and in
    // the reminder sweep whether or not that writer knows this column exists.
    // The writers that raise the count also clear it (`resumeIfRestocked`), so
    // a stale value cannot re-pause the medication the next time it runs out.
    //
    // Nullable with no default: every existing row reads as not paused.
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    // Per-medication notification overrides.
    //
    // NULL means "inherit the account-wide setting on user_preferences".
    // A plain boolean cannot express "unset": every new medication would
    // need configuring up front, and flipping the global toggle would
    // silently stop affecting medications created before the change.
    //
    // notificationsEnabled is a real boolean, not a tri-state — it is the
    // per-medication kill switch and false beats every other column.
    notificationsEnabled: boolean("notifications_enabled").notNull().default(true),
    notifyOverdueEmail: boolean("notify_overdue_email"),
    notifyOverduePush: boolean("notify_overdue_push"),
    notifyLowInventoryEmail: boolean("notify_low_inventory_email"),
    notifyLowInventoryPush: boolean("notify_low_inventory_push"),
    // Re-notification policy. Defaults reproduce today's behaviour
    // exactly: no offset, no repeat, so a slot mints one reminder.
    //
    // notifyRepeatEveryMinutes NULL means "do not repeat". The column
    // accepts any interval; the web picker deliberately offers only what
    // the 30-minute scheduler tick can honour.
    notifyOffsetMinutes: integer("notify_offset_minutes").notNull().default(0),
    notifyRepeatEveryMinutes: integer("notify_repeat_every_minutes"),
    notifyMaxRepeats: integer("notify_max_repeats").notNull().default(3),
    sortOrder: integer("sort_order").notNull().default(0),
    isArchived: boolean("is_archived").notNull().default(false),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    // Lifecycle window. Analytics treats days outside [startedAt, endedAt]
    // as "not expected" — a med added yesterday no longer shows 0%
    // adherence for days before it was added.
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("medications_user_archived_idx").on(table.userId, table.isArchived),
    index("medications_user_name_idx").on(table.userId, table.name),
    index("medications_user_started_idx").on(table.userId, table.startedAt),
  ],
);

export const doseLogs = pgTable(
  "dose_logs",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    medicationId: text("medication_id")
      .notNull()
      .references(() => medications.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull().default(1),
    // How many doses this row ACTUALLY removed from
    // `medications.inventory_count`, after logDose's `GREATEST(0, …)` clamp.
    //
    // Distinct from `quantity`, which is what the user says they took:
    // logging 3 against a stock of 1 has quantity 3 and inventoryApplied 1.
    // `deleteDose` gives back exactly this, so a delete is the precise
    // inverse of the log it undoes. Without it the delete restored the full
    // `quantity` while the log had only deducted the clamped amount, and
    // undoing a dose MINTED stock that never existed.
    //
    // 0 when the medication was not tracking inventory. NULL only on rows
    // written before this column existed — those fall back to `quantity`,
    // i.e. exactly today's behaviour, which is also the guarantee if the
    // migration's backfill is ever skipped by a `drizzle-kit push`.
    inventoryApplied: integer("inventory_applied"),
    takenAt: timestamp("taken_at", { withTimezone: true }).notNull(),
    loggedAt: timestamp("logged_at", { withTimezone: true }).notNull().defaultNow(),
    notes: text("notes"),
    sideEffects:
      jsonb("side_effects").$type<
        Array<{ name: string; severity: "mild" | "moderate" | "severe" }>
      >(),
    status: text("status").notNull().default("taken").$type<DoseLogStatus>(),
    // Delta-sync cursor for the /api/v1 sync endpoint — distinct from
    // takenAt/loggedAt, which are user-facing timestamps. Bumped on
    // every create/update so native clients can page "what changed
    // since my last cursor" without rescanning the whole table.
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("dose_logs_user_taken_idx").on(table.userId, table.takenAt),
    index("dose_logs_med_taken_idx").on(table.medicationId, table.takenAt),
    index("dose_logs_user_status_taken_idx").on(table.userId, table.status, table.takenAt),
    index("dose_logs_user_updated_idx").on(table.userId, table.updatedAt),
  ],
);

export type DoseLogStatus = "taken" | "skipped" | "missed";

/**
 * A deleted dose, kept so its Undo can put it back (spec D4, D6).
 *
 * A restore (`restoreDose`) moves the row back into `dose_logs` under the SAME
 * id. It matches on `(id, deletedAt)` to the millisecond, so an out-of-date
 * Undo can never reverse a newer delete, and only within
 * `DOSE_UNDO_WINDOW_MS` (`$lib/utils/dose-undo`). Expired rows are purged with
 * `FOR UPDATE SKIP LOCKED`, so a purge never waits on a restore (D7).
 *
 * Every `dose_logs` column except `updatedAt` is mirrored here, with the same
 * name, type and nullability. A column the trash lacks is silently lost by a
 * delete-then-Undo, so `tests/unit/dose-log-trash-columns.test.ts` fails when
 * one is added to `dose_logs` alone. `updatedAt` is left out on purpose: it is
 * the sync cursor, and a restore writes it fresh so a delta sync carries the
 * dose back to the Mac app. No column has a default. The row is a copy, and a
 * NOT NULL field the copy forgot must fail the insert, not be invented.
 *
 * `inventoryCredited` is what the delete ACTUALLY gave back to
 * `medications.inventory_count`, and a restore takes back at most that. Never
 * `inventoryApplied`, never `quantity`. It is not a copy of
 * `inventoryApplied`: a delete credits nothing while tracking is off (count
 * NULL), so it is 0 then. Without it, a dose deleted while tracking was off
 * and restored after tracking came back on would take stock that was never
 * given back.
 *
 * `deletedAt` comes from the app clock, read after the medication row lock,
 * so it orders correctly against `dose_logs.loggedAt` for the restore's
 * "logged since the delete" guard.
 *
 * Owners: `src/lib/server/doses.ts` (delete, restore, purge) and
 * `src/lib/server/api/wipe.ts` (Delete dose history). Retention reaches the
 * table only through `purgeExpiredTrash` in `doses.ts`. Both foreign keys
 * cascade, so the archived-medication wipe, import replace mode and account
 * deletion clean it up with no code of their own. Nothing exports it:
 * re-importing a trashed dose would undo its delete.
 */
export const doseLogTrash = pgTable(
  "dose_log_trash",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    medicationId: text("medication_id")
      .notNull()
      .references(() => medications.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
    inventoryApplied: integer("inventory_applied"),
    inventoryCredited: integer("inventory_credited").notNull(),
    takenAt: timestamp("taken_at", { withTimezone: true }).notNull(),
    loggedAt: timestamp("logged_at", { withTimezone: true }).notNull(),
    notes: text("notes"),
    sideEffects:
      jsonb("side_effects").$type<
        Array<{ name: string; severity: "mild" | "moderate" | "severe" }>
      >(),
    status: text("status").notNull().$type<DoseLogStatus>(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("dose_log_trash_user_deleted_idx").on(table.userId, table.deletedAt)],
);

export type ScheduleKind = "fixed_time" | "interval" | "prn";

export const medicationSchedules = pgTable(
  "medication_schedules",
  {
    id: text("id").primaryKey(),
    medicationId: text("medication_id")
      .notNull()
      .references(() => medications.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scheduleKind: text("schedule_kind").notNull().$type<ScheduleKind>(),
    timeOfDay: text("time_of_day"),
    intervalHours: numeric("interval_hours"),
    daysOfWeek: jsonb("days_of_week").$type<number[]>(),
    sortOrder: integer("sort_order").notNull().default(0),
    // Lifecycle window for the schedule itself — lets a user change a
    // dosing schedule without back-filling adherence under the new rate.
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull().defaultNow(),
    effectiveTo: timestamp("effective_to", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("medication_schedules_med_idx").on(table.medicationId),
    index("medication_schedules_user_idx").on(table.userId),
    index("medication_schedules_med_effective_idx").on(table.medicationId, table.effectiveFrom),
  ],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    action: text("action").notNull(),
    changes: jsonb("changes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("audit_logs_user_created_idx").on(table.userId, table.createdAt)],
);

export const userPreferences = pgTable("user_preferences", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  // The (app) layout sets --color-accent inline from this value, and an
  // inline style beats every stylesheet rule — so raising the @theme accent
  // did nothing for a real user until this default moved too. #6366f1 was
  // 4.47:1 with white; #4f46e5 is 6.29:1. Migration 0017 backfills the rows
  // that never customised it.
  accentColor: text("accent_color").notNull().default("#4f46e5"),
  // Defaults to 'dark', not 'system'. The app was dark by construction
  // before 1c, so every existing row belongs to someone who never chose
  // anything — defaulting to 'system' would repaint the app for every user
  // on a light OS, which is a visible change delivered as a feature.
  // Production applies schema with `drizzle-kit push` (scripts/vercel-build.mjs),
  // so no backfill in the migration body ever runs in prod: this DEFAULT is
  // the only mechanism that reaches existing rows, and NOT NULL is what
  // makes it apply to them.
  theme: text("theme").notNull().default("dark"),
  dateFormat: text("date_format").notNull().default("DD/MM/YYYY"),
  timeFormat: text("time_format").notNull().default("12h"),
  uiDensity: text("ui_density").notNull().default("comfortable"),
  reducedMotion: boolean("reduced_motion").notNull().default(false),
  // Channel-specific preferences. Replaced the legacy
  // email_reminders / low_inventory_alerts columns in migration 0011
  // and the legacy columns were dropped in 0013 once the dual-write
  // window had elapsed.
  overdueEmailReminders: boolean("overdue_email_reminders").notNull().default(true),
  overduePushReminders: boolean("overdue_push_reminders").notNull().default(true),
  lowInventoryEmailAlerts: boolean("low_inventory_email_alerts").notNull().default(true),
  lowInventoryPushAlerts: boolean("low_inventory_push_alerts").notNull().default(false),
  doseLogPageSize: integer("dose_log_page_size").notNull().default(20),
  heatmapPeriod: integer("heatmap_period").notNull().default(90),
  exportFormat: text("export_format").notNull().default("pdf"),
  // Dashboard layout (Phase 1). NULL means "the product default for this
  // account's variant", so accounts that never customise stay on whatever the
  // default becomes, and Reset is a write of NULL. A subset is valid: the
  // resolver inserts missing ids at their default position. Hidden state is
  // NOT encoded here (see the show flags), so re-showing a section restores its place.
  dashboardSectionOrder: jsonb("dashboard_section_order").$type<DashboardSectionId[]>(),
  // Named positively so DEFAULT true = today. Done has no flag: it cannot be hidden.
  // Phase 2 rule, recorded here: Later mode must not gain an "off" value;
  // dashboardShowLater is the only owner of "is Later shown".
  dashboardShowLater: boolean("dashboard_show_later").notNull().default(true),
  dashboardShowQuickLog: boolean("dashboard_show_quick_log").notNull().default(true),
  dashboardShowRefills: boolean("dashboard_show_refills").notNull().default(true),
  // formatTimeSince's hours-before-days switch, in hours. 48 = Phase 0 behaviour.
  timeSinceDaysFromHours: integer("time_since_days_from_hours").notNull().default(48),
  // Phase 2. text + a zod enum, like time_format / export_format. The DEFAULTs
  // are today's page. Later mode has no "off": dashboardShowLater owns that.
  dashboardLaterMode: text("dashboard_later_mode")
    .$type<DashboardLaterMode>()
    .notNull()
    .default("next"),
  dashboardDoneTime: text("dashboard_done_time").$type<DoneTimeDisplay>().notNull().default("both"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull().default(1),
  resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
});

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("push_subscriptions_user_idx").on(table.userId)],
);

export const emailVerificationTokens = pgTable("email_verification_tokens", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type ReminderStatus = "pending" | "sent" | "failed";
export type ReminderChannelStatus = "not_configured" | "pending" | "sent" | "failed";

export const reminderEvents = pgTable(
  "reminder_events",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    medicationId: text("medication_id")
      .notNull()
      .references(() => medications.id, { onDelete: "cascade" }),
    reminderType: text("reminder_type").notNull(),
    // sentAt is the time the row was first inserted. lastAttemptAt
    // advances on every retry. The dedupe key gives idempotency; the
    // status fields make "row exists" no longer mean "send succeeded".
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    dedupeKey: text("dedupe_key").notNull().unique(),
    status: text("status").notNull().default("pending").$type<ReminderStatus>(),
    emailStatus: text("email_status")
      .notNull()
      .default("not_configured")
      .$type<ReminderChannelStatus>(),
    pushStatus: text("push_status")
      .notNull()
      .default("not_configured")
      .$type<ReminderChannelStatus>(),
    attemptCount: integer("attempt_count").notNull().default(1),
    lastError: text("last_error"),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("reminder_events_user_sent_idx").on(table.userId, table.sentAt),
    // Partial index — only failed rows are eligible for retry, so we
    // only index those.
    index("reminder_events_retryable_idx")
      .on(table.status, table.lastAttemptAt)
      .where(sql`${table.status} = 'failed'`),
  ],
);

// `dose_restored` is a delete's Undo taking back what that delete credited,
// and never more (see `doseLogTrash.inventoryCredited`). A type here has four
// homes that must move together: this union, the import enum in
// validation.ts, the history labels on the medication page, and the eventType
// list in docs/api-v1-contract.md. tests/unit/inventory-event-types.test.ts
// holds the first three.
export type InventoryEventType =
  | "dose_taken"
  | "dose_deleted"
  | "dose_restored"
  | "dose_quantity_updated"
  | "manual_adjustment"
  | "refill"
  | "correction";

export const inventoryEvents = pgTable(
  "inventory_events",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    medicationId: text("medication_id")
      .notNull()
      .references(() => medications.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull().$type<InventoryEventType>(),
    // Signed delta applied to inventory_count. dose_taken and
    // dose_restored are negative, refill / dose_deleted (taken) are
    // positive, manual_adjustment and correction can be either.
    quantityChange: integer("quantity_change").notNull(),
    // Snapshot of the count immediately before and after the change.
    // Nullable for medications without inventory tracking, where the
    // event is recorded for traceability but the count is undefined.
    previousCount: integer("previous_count"),
    newCount: integer("new_count"),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("inventory_events_user_created_idx").on(table.userId, table.createdAt),
    index("inventory_events_med_created_idx").on(table.medicationId, table.createdAt),
  ],
);

export const reauthTokens = pgTable(
  "reauth_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    purpose: text("purpose").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("reauth_tokens_user_purpose_idx").on(table.userId, table.purpose)],
);

// Records a deletion of a synced entity so native clients can remove
// their local copy on the next delta sync, instead of only ever
// learning about creates/updates. entityType mirrors the sync-eligible
// tables: 'medication' | 'dose_log' | 'medication_schedule' |
// 'inventory_event'.
export const syncTombstones = pgTable(
  "sync_tombstones",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    entityType: text("entity_type").notNull(), // 'medication' | 'dose_log' | 'medication_schedule' | 'inventory_event'
    entityId: text("entity_id").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("sync_tombstones_user_deleted_idx").on(table.userId, table.deletedAt)],
);

// Idempotency ledger for /api/v1 write commands. A client retries a
// command with the same idempotencyKey after a dropped response; the
// API looks up (userId, idempotencyKey) first and replays the stored
// result instead of re-applying the mutation.
export const apiCommands = pgTable(
  "api_commands",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    result: jsonb("result").$type<unknown>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.idempotencyKey] })],
);
