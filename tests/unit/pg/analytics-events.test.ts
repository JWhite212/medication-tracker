// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

vi.mock("$lib/server/db", async () => (await import("../helpers/pg-db")).dbMock);

import { pgDb } from "../helpers/pg-db";
import { inventoryEvents } from "../../../src/lib/server/db/schema";

const { getDoseEvents, getInventoryEvents, getMedicationFacts } =
  await import("../../../src/lib/server/analytics/events");
const { getDailyDoseCounts } = await import("../../../src/lib/server/analytics");

/**
 * Which rows these three queries return is decided by their predicates: the
 * user scope, the window and the medication filter. A fixture cannot evaluate
 * those, so they run against PGlite.
 */

const NOW = new Date("2026-06-15T12:00:00Z");

beforeAll(() => {
  // Date only: faking all timers stalls PGlite.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterAll(() => {
  vi.useRealTimers();
});

let ledgerSeq = 0;
async function seedLedger(over: Partial<typeof inventoryEvents.$inferInsert> = {}) {
  ledgerSeq += 1;
  await pgDb.db.insert(inventoryEvents).values({
    id: `e${ledgerSeq}`,
    userId: "u1",
    medicationId: "m1",
    eventType: "refill",
    quantityChange: 30,
    createdAt: new Date("2026-06-10T08:00:00Z"),
    ...over,
  });
}

beforeEach(async () => {
  await pgDb.reset();
  await pgDb.seedUser();
  await pgDb.seedMedication();
  await pgDb.seedMedication({ id: "m2", name: "Second", sortOrder: 1 });
  await pgDb.seedUser({ id: "u2", email: "u2@example.com" });
  await pgDb.seedMedication({ id: "other", userId: "u2", name: "Not mine" });
});

describe("getDoseEvents", () => {
  it("returns every status in the window, oldest first, for this user only", async () => {
    await pgDb.seedDose({ id: "late", takenAt: new Date("2026-06-12T08:00:00Z") });
    await pgDb.seedDose({
      id: "skip",
      takenAt: new Date("2026-06-11T08:00:00Z"),
      status: "skipped",
    });
    await pgDb.seedDose({
      id: "missed",
      takenAt: new Date("2026-06-10T08:00:00Z"),
      status: "missed",
    });
    await pgDb.seedDose({ id: "old", takenAt: new Date("2026-04-01T08:00:00Z") });
    await pgDb.seedDose({
      id: "theirs",
      userId: "u2",
      medicationId: "other",
      takenAt: new Date("2026-06-12T08:00:00Z"),
    });

    const rows = await getDoseEvents("u1", 30, "UTC");

    expect(rows.map((r) => [r.id, r.status])).toEqual([
      ["missed", "missed"],
      ["skip", "skipped"],
      ["late", "taken"],
    ]);
  });

  it("covers the same taken doses as the page's daily count", async () => {
    // The first day of a 30-day preset starts at local midnight, not 30 x 24h
    // before now: 16 May 00:30 is inside, 15 May 23:30 is not.
    await pgDb.seedDose({ id: "edge-in", takenAt: new Date("2026-05-16T00:30:00Z") });
    await pgDb.seedDose({ id: "edge-out", takenAt: new Date("2026-05-15T23:30:00Z") });

    const rows = await getDoseEvents("u1", 30, "UTC");
    const counts = await getDailyDoseCounts("u1", 30, "UTC");

    expect(rows.map((r) => r.id)).toEqual(["edge-in"]);
    expect(counts.reduce((n, d) => n + d.count, 0)).toBe(rows.length);
  });

  it("honours a custom range and the medication filter", async () => {
    await pgDb.seedDose({ id: "a", takenAt: new Date("2026-03-05T08:00:00Z") });
    await pgDb.seedDose({
      id: "b",
      medicationId: "m2",
      takenAt: new Date("2026-03-06T08:00:00Z"),
    });
    await pgDb.seedDose({ id: "c", takenAt: new Date("2026-03-20T08:00:00Z") });

    const range = { from: new Date("2026-03-01T00:00:00Z"), to: new Date("2026-03-10T00:00:00Z") };
    expect((await getDoseEvents("u1", 30, "UTC", range)).map((r) => r.id)).toEqual(["a", "b"]);
    expect(
      (await getDoseEvents("u1", 30, "UTC", { ...range, medicationIds: ["m2"] })).map((r) => r.id),
    ).toEqual(["b"]);
  });

  it("does not select notes", async () => {
    await pgDb.seedDose({ takenAt: new Date("2026-06-12T08:00:00Z"), notes: "private words" });
    const [row] = await getDoseEvents("u1", 30, "UTC");
    expect(Object.keys(row).sort()).toEqual([
      "id",
      "medicationId",
      "quantity",
      "sideEffects",
      "status",
      "takenAt",
    ]);
  });
});

describe("getInventoryEvents", () => {
  it("returns this user's ledger rows created in the window, oldest first", async () => {
    await seedLedger({ id: "second", createdAt: new Date("2026-06-11T08:00:00Z") });
    await seedLedger({ id: "first", createdAt: new Date("2026-06-10T08:00:00Z") });
    await seedLedger({ id: "old", createdAt: new Date("2026-04-01T08:00:00Z") });
    await seedLedger({ id: "theirs", userId: "u2", medicationId: "other" });

    expect((await getInventoryEvents("u1", 30, "UTC")).map((r) => r.id)).toEqual([
      "first",
      "second",
    ]);
  });

  it("closes a custom range at its end and applies the medication filter", async () => {
    await seedLedger({ id: "in", createdAt: new Date("2026-03-05T08:00:00Z") });
    await seedLedger({
      id: "in-m2",
      medicationId: "m2",
      createdAt: new Date("2026-03-06T08:00:00Z"),
    });
    await seedLedger({ id: "after", createdAt: new Date("2026-03-20T08:00:00Z") });

    const range = { from: new Date("2026-03-01T00:00:00Z"), to: new Date("2026-03-10T00:00:00Z") };
    expect((await getInventoryEvents("u1", 30, "UTC", range)).map((r) => r.id)).toEqual([
      "in",
      "in-m2",
    ]);
    expect(
      (await getInventoryEvents("u1", 30, "UTC", { ...range, medicationIds: ["m2"] })).map(
        (r) => r.id,
      ),
    ).toEqual(["in-m2"]);
  });
});

describe("getMedicationFacts", () => {
  it("lists this user's medications, archived ones last, and applies the filter", async () => {
    await pgDb.seedMedication({
      id: "m3",
      name: "Stopped",
      isArchived: true,
      archivedAt: new Date("2026-06-01T00:00:00Z"),
      inventoryCount: 4,
    });

    const facts = await getMedicationFacts("u1");
    expect(facts.map((f) => f.id)).toEqual(["m1", "m2", "m3"]);
    expect(facts[2]).toMatchObject({ isArchived: true, inventoryCount: 4 });
    expect(facts[0].inventoryCount).toBeNull();

    expect((await getMedicationFacts("u1", { medicationIds: ["m2"] })).map((f) => f.id)).toEqual([
      "m2",
    ]);
  });
});
