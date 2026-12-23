// @vitest-environment node
/**
 * "Pause until restocked", where the database decides the outcome.
 *
 * Three things are decided by SQL and so are tested here, not on fake-db:
 *   - whether a pause or a resume matches a row at all (each is one guarded
 *     UPDATE, a transition like archiving);
 *   - whether a stock write ends the pause (`resumeIfRestocked`'s predicate,
 *     run after each real writer's own count write);
 *   - whether the overdue sweep's WHERE lets a medication through.
 *
 * The rule has two spellings, `isPausedForStock` (TypeScript, the dashboard)
 * and `pausedForStock` (SQL, the sweep). The first describe holds them
 * together over every combination, and the last runs the real dashboard load
 * and the real sweep over the same rows.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

vi.mock("$lib/server/db", async () => (await import("../helpers/pg-db")).dbMock);
vi.mock("$lib/server/email", () => ({
  sendReminderEmail: vi.fn(async () => ({ ok: true })),
  sendLowInventoryEmail: vi.fn(async () => ({ ok: true })),
  isEmailConfigured: () => true,
}));
vi.mock("$lib/server/push", () => ({
  sendPushNotification: vi.fn(async () => ({ ok: true })),
  hasPushSubscriptions: vi.fn(async () => false),
}));

import { pgDb, queryLog } from "../helpers/pg-db";
import { auditLogs, medications, reminderEvents } from "../../../src/lib/server/db/schema";
import { isPausedForStock } from "$lib/utils/stock-pause";

const { pausedForStock, pauseMedicationForStock, pauseAllOutOfStock, resumeMedications } =
  await import("../../../src/lib/server/stock-pause");
const { refillMedication, adjustInventory } =
  await import("../../../src/lib/server/inventory-events");
const { updateMedicationWithSchedules } = await import("../../../src/lib/server/medications");
const { logDose, deleteDose, updateDose } = await import("../../../src/lib/server/doses");
const { checkOverdueMedications, checkLowInventoryMedications } =
  await import("../../../src/lib/server/reminders");
const { loadDashboard } = await import("../../../src/lib/server/dashboard/load");
const { getRefillForecast } = await import("../../../src/lib/server/inventory");

const NOW = new Date("2026-05-01T14:30:00.000Z");
const PAUSED_AT = new Date("2026-04-30T10:00:00.000Z");
const STARTED = new Date("2026-01-01T00:00:00.000Z");

async function med(id = "m1") {
  const [row] = await pgDb.db.select().from(medications).where(eq(medications.id, id));
  return row;
}

async function pauseAudits(id = "m1") {
  const rows = await pgDb.db.select().from(auditLogs).where(eq(auditLogs.entityId, id));
  return rows.filter((r) => r.changes && "pausedAt" in (r.changes as object));
}

async function overdueClaims(): Promise<string[]> {
  const rows = await pgDb.db.select().from(reminderEvents);
  return rows.filter((r) => r.reminderType === "overdue").map((r) => r.medicationId ?? "");
}

beforeEach(async () => {
  await pgDb.reset();
  await pgDb.seedUser({ timezone: "UTC", emailVerified: true });
  await pgDb.seedPreferences();
  // Date only: faking every timer stalls PGlite's WASM layer.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  queryLog.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the rule's two spellings agree", () => {
  it("pausedForStock (SQL) equals isPausedForStock (TypeScript) for every count and flag", async () => {
    const counts = [null, 0, 1, 30];
    const flags = [null, PAUSED_AT];
    let n = 0;
    for (const inventoryCount of counts) {
      for (const pausedAt of flags) {
        n += 1;
        await pgDb.seedMedication({ id: `m${n}`, inventoryCount, pausedAt });
      }
    }

    const rows = await pgDb.db
      .select({
        id: medications.id,
        inventoryCount: medications.inventoryCount,
        pausedAt: medications.pausedAt,
        paused: sql<boolean>`${pausedForStock}`,
      })
      .from(medications);

    expect(rows).toHaveLength(8);
    for (const row of rows) {
      expect(row.paused, `${row.inventoryCount} / ${row.pausedAt}`).toBe(isPausedForStock(row));
    }
    // Exactly one combination is paused: the flag set AND nothing left.
    expect(rows.filter((r) => r.paused).map((r) => [r.inventoryCount, r.pausedAt])).toEqual([
      [0, PAUSED_AT],
    ]);
  });
});

describe("pauseMedicationForStock", () => {
  it("pauses a medication with no stock left, stamps the instant and audits it once", async () => {
    await pgDb.seedMedication({ inventoryCount: 0 });

    expect(await pauseMedicationForStock("u1", "m1")).toBe(true);

    const row = await med();
    expect(row.pausedAt).toEqual(NOW);
    expect(row.updatedAt).toEqual(NOW);
    const audits = await pauseAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0].changes).toEqual({ pausedAt: { from: null, to: NOW.toISOString() } });
  });

  it("is a transition: a second press neither re-stamps the instant nor audits again", async () => {
    await pgDb.seedMedication({ inventoryCount: 0 });
    await pauseMedicationForStock("u1", "m1");

    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    expect(await pauseMedicationForStock("u1", "m1")).toBe(false);

    expect((await med()).pausedAt).toEqual(NOW);
    expect(await pauseAudits()).toHaveLength(1);
  });

  it.each([
    ["has stock", { inventoryCount: 1 }],
    ["does not track stock", { inventoryCount: null }],
    ["is archived", { inventoryCount: 0, isArchived: true }],
  ])("refuses a medication that %s", async (_why, overrides) => {
    await pgDb.seedMedication(overrides);

    expect(await pauseMedicationForStock("u1", "m1")).toBe(false);

    expect((await med()).pausedAt).toBeNull();
    expect(await pauseAudits()).toHaveLength(0);
  });

  it("refuses another user's medication", async () => {
    await pgDb.seedUser({ id: "u2", email: "u2@example.com" });
    await pgDb.seedMedication({ inventoryCount: 0 });

    expect(await pauseMedicationForStock("u2", "m1")).toBe(false);
    expect((await med()).pausedAt).toBeNull();
  });
});

describe("pauseAllOutOfStock", () => {
  it("pauses every active out-of-stock medication of the user's and nothing else", async () => {
    await pgDb.seedUser({ id: "u2", email: "u2@example.com" });
    await pgDb.seedMedication({ id: "m-out-a", inventoryCount: 0 });
    await pgDb.seedMedication({ id: "m-out-b", inventoryCount: 0 });
    await pgDb.seedMedication({ id: "m-stocked", inventoryCount: 4 });
    await pgDb.seedMedication({ id: "m-untracked", inventoryCount: null });
    await pgDb.seedMedication({ id: "m-archived", inventoryCount: 0, isArchived: true });
    await pgDb.seedMedication({ id: "m-already", inventoryCount: 0, pausedAt: PAUSED_AT });
    await pgDb.seedMedication({ id: "m-theirs", userId: "u2", inventoryCount: 0 });

    expect(await pauseAllOutOfStock("u1")).toBe(2);

    const rows = await pgDb.db.select().from(medications);
    const pausedAt = Object.fromEntries(rows.map((r) => [r.id, r.pausedAt]));
    expect(pausedAt).toEqual({
      "m-out-a": NOW,
      "m-out-b": NOW,
      "m-stocked": null,
      "m-untracked": null,
      "m-archived": null,
      // Not re-stamped.
      "m-already": PAUSED_AT,
      "m-theirs": null,
    });
    expect(await pauseAudits("m-out-a")).toHaveLength(1);
    expect(await pauseAudits("m-already")).toHaveLength(0);
  });

  it("takes its medication locks in ascending id order, inside the update", async () => {
    await pgDb.seedMedication({ inventoryCount: 0 });
    queryLog.length = 0;

    await pauseAllOutOfStock("u1");

    // PGlite cannot race the deadlock this prevents; its SQL is pinned instead.
    const update = queryLog.find((q) => q.startsWith(`update "medications"`));
    expect(update).toMatch(/order by "medications"\."id" asc for update\)/);
  });
});

describe("resumeMedications", () => {
  it("resumes one medication by id and leaves the others paused", async () => {
    await pgDb.seedMedication({ id: "m1", inventoryCount: 0, pausedAt: PAUSED_AT });
    await pgDb.seedMedication({ id: "m2", inventoryCount: 0, pausedAt: PAUSED_AT });

    expect(await resumeMedications("u1", "m1")).toBe(1);

    expect((await med("m1")).pausedAt).toBeNull();
    expect((await med("m2")).pausedAt).toEqual(PAUSED_AT);
    expect(await pauseAudits("m1")).toHaveLength(1);
  });

  it("resumes every paused medication of the user's without an id, and only theirs", async () => {
    await pgDb.seedUser({ id: "u2", email: "u2@example.com" });
    await pgDb.seedMedication({ id: "m1", inventoryCount: 0, pausedAt: PAUSED_AT });
    await pgDb.seedMedication({ id: "m2", inventoryCount: 0, pausedAt: PAUSED_AT });
    await pgDb.seedMedication({ id: "m3", inventoryCount: 0 });
    await pgDb.seedMedication({ id: "m4", userId: "u2", inventoryCount: 0, pausedAt: PAUSED_AT });

    expect(await resumeMedications("u1")).toBe(2);

    expect((await med("m1")).pausedAt).toBeNull();
    expect((await med("m2")).pausedAt).toBeNull();
    expect((await med("m4")).pausedAt).toEqual(PAUSED_AT);
  });

  it("moves nothing, and audits nothing, when the medication is not paused", async () => {
    await pgDb.seedMedication({ inventoryCount: 0 });

    expect(await resumeMedications("u1", "m1")).toBe(0);
    expect(await pauseAudits()).toHaveLength(0);
  });
});

/** Exactly what `seedMedication` holds, so only the count differs per case. */
const formInput = (inventoryCount: number | undefined) => ({
  name: "Test Med",
  dosageAmount: "1",
  dosageUnit: "mg",
  form: "tablet" as const,
  category: "supplement" as const,
  colour: "#ffffff",
  pattern: "solid" as const,
  scheduleType: "scheduled" as const,
  scheduleIntervalHours: undefined,
  inventoryCount,
  notificationsEnabled: true,
  notifyOverdueEmail: null,
  notifyOverduePush: null,
  notifyLowInventoryEmail: null,
  notifyLowInventoryPush: null,
  notifyOffsetMinutes: 0,
  notifyRepeatEveryMinutes: null,
  notifyMaxRepeats: 3,
});

describe("restocking ends the pause, through every writer that can raise the count", () => {
  beforeEach(async () => {
    await pgDb.seedMedication({ inventoryCount: 0, pausedAt: PAUSED_AT });
  });

  it("a refill", async () => {
    await refillMedication("u1", "m1", 30);

    const row = await med();
    expect(row.inventoryCount).toBe(30);
    expect(row.pausedAt).toBeNull();
    // The resume is audited, and says only that the pause ended.
    const audits = await pauseAudits();
    expect(audits.map((a) => a.changes)).toEqual([{ pausedAt: { from: "paused", to: null } }]);
  });

  it("a manual adjustment up from 0", async () => {
    await adjustInventory("u1", "m1", 5);

    expect((await med()).pausedAt).toBeNull();
  });

  it("the edit form's absolute count, which writes no ledger row", async () => {
    await updateMedicationWithSchedules("u1", "m1", formInput(12), []);

    const row = await med();
    expect(row.inventoryCount).toBe(12);
    expect(row.pausedAt).toBeNull();
  });

  it("the edit form turning stock tracking off", async () => {
    await updateMedicationWithSchedules("u1", "m1", formInput(undefined), []);

    const row = await med();
    expect(row.inventoryCount).toBeNull();
    expect(row.pausedAt).toBeNull();
  });

  it("a deleted dose giving its stock back", async () => {
    // The dose that emptied the bottle: it took 1.
    await pgDb.seedDose({ id: "d-last", quantity: 1, inventoryApplied: 1 });

    await deleteDose("u1", "d-last", { keepForUndo: true });

    const row = await med();
    expect(row.inventoryCount).toBe(1);
    expect(row.pausedAt).toBeNull();
  });

  it("a dose's quantity lowered, crediting the difference", async () => {
    await pgDb.seedDose({ id: "d-two", quantity: 2, inventoryApplied: 2 });

    await updateDose("u1", "d-two", { quantity: 1 });

    const row = await med();
    expect(row.inventoryCount).toBe(1);
    expect(row.pausedAt).toBeNull();
  });
});

describe("a write that leaves the count at 0 leaves the pause alone", () => {
  beforeEach(async () => {
    await pgDb.seedMedication({ inventoryCount: 0, pausedAt: PAUSED_AT });
  });

  it("a dose logged against an empty bottle", async () => {
    await logDose("u1", "m1", 1);

    const row = await med();
    expect(row.inventoryCount).toBe(0);
    expect(row.pausedAt).toEqual(PAUSED_AT);
  });

  it("the edit form saved with the count still 0", async () => {
    await updateMedicationWithSchedules("u1", "m1", formInput(0), []);

    expect((await med()).pausedAt).toEqual(PAUSED_AT);
    expect(await pauseAudits()).toHaveLength(0);
  });

  it("deleting a skipped dose, which never took stock", async () => {
    await pgDb.seedDose({ id: "d-skip", status: "skipped", inventoryApplied: 0 });

    await deleteDose("u1", "d-skip", { keepForUndo: true });

    expect((await med()).pausedAt).toEqual(PAUSED_AT);
  });
});

describe("the overdue sweep", () => {
  async function seedDue(overrides: Parameters<typeof pgDb.seedMedication>[0]) {
    await pgDb.seedMedication({ startedAt: STARTED, ...overrides });
    await pgDb.seedSchedule({ medicationId: overrides?.id ?? "m1", timeOfDay: "08:00" });
  }

  it("control: an out-of-stock medication that is NOT paused is still reminded about", async () => {
    await seedDue({ inventoryCount: 0 });

    await checkOverdueMedications();

    expect(await overdueClaims()).toEqual(["m1"]);
  });

  it("sends nothing, and claims no reminder slot, for a paused medication", async () => {
    await seedDue({ inventoryCount: 0, pausedAt: PAUSED_AT });

    await checkOverdueMedications();

    expect(await overdueClaims()).toEqual([]);
  });

  it("reminds again once it is resumed by hand, with the slot's first reminder unspent", async () => {
    await seedDue({ inventoryCount: 0, pausedAt: PAUSED_AT });
    await checkOverdueMedications();

    await resumeMedications("u1", "m1");
    await checkOverdueMedications();

    expect(await overdueClaims()).toEqual(["m1"]);
  });

  it("reminds about a medication whose stock came back through a writer that left pausedAt set", async () => {
    // Import and any future writer: the count alone ends the pause.
    await seedDue({ inventoryCount: 14, pausedAt: PAUSED_AT });

    await checkOverdueMedications();

    expect(await overdueClaims()).toEqual(["m1"]);
  });

  it("pauses only the medication paused, not its neighbours", async () => {
    await seedDue({ id: "m1", inventoryCount: 0, pausedAt: PAUSED_AT });
    await seedDue({ id: "m2", inventoryCount: 9 });
    await seedDue({ id: "m3", inventoryCount: null });

    await checkOverdueMedications();

    expect((await overdueClaims()).sort()).toEqual(["m2", "m3"]);
  });
});

describe("the low-stock alert keeps running while paused", () => {
  it("still alerts about a paused medication at its threshold", async () => {
    await pgDb.seedMedication({
      inventoryCount: 0,
      inventoryAlertThreshold: 5,
      pausedAt: PAUSED_AT,
    });

    await checkLowInventoryMedications();

    const rows = await pgDb.db.select().from(reminderEvents);
    expect(rows.map((r) => r.reminderType)).toEqual(["low_inventory"]);
  });
});

describe("the Refills forecast keeps listing a paused medication", () => {
  it("lists it at its tier and marks it paused; an unpaused or restocked one is not marked", async () => {
    // One dose a day through the legacy interval column, so a count reads as days.
    const daily = { scheduleType: "scheduled", scheduleIntervalHours: "24" };
    await pgDb.seedMedication({ id: "m-paused", ...daily, inventoryCount: 0, pausedAt: PAUSED_AT });
    await pgDb.seedMedication({ id: "m-out", ...daily, inventoryCount: 0 });
    await pgDb.seedMedication({ id: "m-stale", ...daily, inventoryCount: 2, pausedAt: PAUSED_AT });

    const forecast = await getRefillForecast("u1");

    expect(
      Object.fromEntries(forecast.map((e) => [e.medicationId, [e.severity, e.paused]])),
    ).toEqual({
      "m-paused": ["critical", true],
      "m-out": ["critical", false],
      "m-stale": ["critical", false],
    });
  });
});

describe("the dashboard and the sweep agree", () => {
  /** Whether the real dashboard load lists the medication as due or upcoming. */
  async function onDashboard(id: string): Promise<boolean> {
    const data = await loadDashboard("u1", "UTC", NOW);
    const due = [...data.earlier, ...data.today].some((card) => card.medicationId === id);
    return due || data.later.some((row) => row.medicationId === id);
  }

  async function reminded(id: string): Promise<boolean> {
    await pgDb.db.delete(reminderEvents);
    await checkOverdueMedications();
    return (await overdueClaims()).includes(id);
  }

  it("at every step of pause, restock and running out again", async () => {
    // 08:00 has passed (it is 14:30), so the slot is overdue on both surfaces.
    await pgDb.seedMedication({ inventoryCount: 0, startedAt: STARTED });
    await pgDb.seedSchedule({ timeOfDay: "08:00" });

    expect([await onDashboard("m1"), await reminded("m1")]).toEqual([true, true]);

    await pauseMedicationForStock("u1", "m1");
    expect([await onDashboard("m1"), await reminded("m1")]).toEqual([false, false]);
    expect((await loadDashboard("u1", "UTC", NOW)).stockPause).toEqual({
      outOfStock: [],
      paused: [{ medicationId: "m1", name: "Test Med" }],
    });

    await refillMedication("u1", "m1", 2);
    expect([await onDashboard("m1"), await reminded("m1")]).toEqual([true, true]);

    // Runs out again: not paused, because the refill cleared the flag. A
    // stale flag would re-pause here with nobody asking.
    await logDose("u1", "m1", 2, new Date("2026-04-30T08:00:00.000Z"));
    expect((await med()).inventoryCount).toBe(0);
    expect([await onDashboard("m1"), await reminded("m1")]).toEqual([true, true]);
    expect((await loadDashboard("u1", "UTC", NOW)).stockPause).toEqual({
      outOfStock: [{ medicationId: "m1", name: "Test Med" }],
      paused: [],
    });
  });
});
