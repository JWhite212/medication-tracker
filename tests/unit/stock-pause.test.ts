// "Pause until restocked", the parts decided in TypeScript: the rule itself,
// the notice's two lists, and what the dashboard composer does with a paused
// medication. The SQL side, the writers and the reminder sweep are on PGlite
// in tests/unit/pg/stock-pause.test.ts.
import { describe, it, expect } from "vitest";
import { isOutOfStock, isPausedForStock, summariseStockPause } from "$lib/utils/stock-pause";
import {
  composeDashboardPageData,
  type DashboardCompositionInputs,
} from "$lib/server/dashboard/page-data";
import type { DoseLogWithMedication, Medication } from "$lib/types";
import type { MedicationSchedule } from "$lib/server/schedules";

const PAUSED_AT = new Date("2026-04-15T10:00:00.000Z");

describe("isOutOfStock", () => {
  it.each([
    [0, true],
    [1, false],
    [30, false],
    // Untracked: nothing would ever say it had been restocked.
    [null, false],
  ])("a count of %s → %s", (inventoryCount, expected) => {
    expect(isOutOfStock({ inventoryCount })).toBe(expected);
  });
});

describe("isPausedForStock", () => {
  it("is true only while the flag is set AND nothing is left", () => {
    expect(isPausedForStock({ inventoryCount: 0, pausedAt: PAUSED_AT })).toBe(true);
    expect(isPausedForStock({ inventoryCount: 0, pausedAt: null })).toBe(false);
    // Stock came back through a writer that left the flag set.
    expect(isPausedForStock({ inventoryCount: 3, pausedAt: PAUSED_AT })).toBe(false);
    expect(isPausedForStock({ inventoryCount: null, pausedAt: PAUSED_AT })).toBe(false);
  });

  it("reads a serialised instant, and a row without the field as not paused", () => {
    expect(isPausedForStock({ inventoryCount: 0, pausedAt: PAUSED_AT.toISOString() })).toBe(true);
    expect(isPausedForStock({ inventoryCount: 0 })).toBe(false);
  });
});

describe("summariseStockPause", () => {
  it("lists each out-of-stock medication once, by whether it is paused, in the order given", () => {
    const meds = [
      { id: "a", name: "Alpha", inventoryCount: 0, pausedAt: null },
      { id: "b", name: "Beta", inventoryCount: 0, pausedAt: PAUSED_AT },
      { id: "c", name: "Gamma", inventoryCount: 4, pausedAt: PAUSED_AT },
      { id: "d", name: "Delta", inventoryCount: null, pausedAt: null },
      { id: "e", name: "Epsilon", inventoryCount: 0, pausedAt: null },
    ];
    expect(summariseStockPause(meds)).toEqual({
      outOfStock: [
        { medicationId: "a", name: "Alpha" },
        { medicationId: "e", name: "Epsilon" },
      ],
      paused: [{ medicationId: "b", name: "Beta" }],
    });
  });
});

// UTC, so a local time is its ISO string. 2026-04-16 is a Thursday.
const thu = (hhmm: string) => `2026-04-16T${hhmm}:00.000Z`;
const EPOCH = new Date("2026-01-01T00:00:00Z");
const NOW = new Date(thu("14:30"));

function makeMed(overrides: Partial<Medication> & Pick<Medication, "id" | "name">): Medication {
  return {
    userId: "u1",
    dosageAmount: "1",
    dosageUnit: "mg",
    form: "tablet",
    category: "other",
    colour: "#6366f1",
    colourSecondary: null,
    pattern: "solid",
    notes: null,
    scheduleType: "scheduled",
    scheduleIntervalHours: null,
    inventoryCount: null,
    inventoryAlertThreshold: null,
    lowInventoryEpisodeAt: null,
    pausedAt: null,
    notificationsEnabled: true,
    notifyOverdueEmail: null,
    notifyOverduePush: null,
    notifyLowInventoryEmail: null,
    notifyLowInventoryPush: null,
    notifyOffsetMinutes: 0,
    notifyRepeatEveryMinutes: null,
    notifyMaxRepeats: 3,
    sortOrder: 0,
    isArchived: false,
    archivedAt: null,
    startedAt: EPOCH,
    endedAt: null,
    createdAt: EPOCH,
    updatedAt: EPOCH,
    ...overrides,
  };
}

function schedule(
  med: Medication,
  kind: "fixed_time" | "prn",
  timeOfDay: string | null,
): MedicationSchedule {
  return {
    id: `${med.id}-${timeOfDay ?? "prn"}`,
    medicationId: med.id,
    userId: "u1",
    scheduleKind: kind,
    timeOfDay,
    intervalHours: null,
    daysOfWeek: null,
    sortOrder: 0,
    effectiveFrom: EPOCH,
    effectiveTo: null,
    createdAt: EPOCH,
  };
}

function dose(id: string, med: Medication, takenAt: string): DoseLogWithMedication {
  return {
    id,
    userId: "u1",
    medicationId: med.id,
    quantity: 1,
    status: "taken",
    takenAt: new Date(takenAt),
    loggedAt: new Date(takenAt),
    updatedAt: new Date(takenAt),
    notes: null,
    sideEffects: null,
    medication: {
      name: med.name,
      dosageAmount: med.dosageAmount,
      dosageUnit: med.dosageUnit,
      form: med.form,
      colour: med.colour,
      colourSecondary: med.colourSecondary,
      pattern: med.pattern,
    },
  };
}

/** Elvanse at 08:00 and 20:00: at 14:30 one slot is overdue and one is ahead. */
function compose(
  elvanse: Partial<Medication>,
  extra: {
    meds?: Medication[];
    schedules?: MedicationSchedule[];
    doses?: DoseLogWithMedication[];
  } = {},
) {
  const med = makeMed({ id: "elv", name: "Elvanse", ...elvanse });
  const rows = [schedule(med, "fixed_time", "08:00"), schedule(med, "fixed_time", "20:00")];
  const schedulesByMedId = new Map<string, MedicationSchedule[]>([[med.id, rows]]);
  for (const row of extra.schedules ?? []) {
    schedulesByMedId.set(row.medicationId, [
      ...(schedulesByMedId.get(row.medicationId) ?? []),
      row,
    ]);
  }
  const input: DashboardCompositionInputs = {
    medications: [med, ...(extra.meds ?? [])],
    schedulesByMedId,
    doses: extra.doses ?? [],
    lastDoses: [],
    now: NOW,
    timezone: "UTC",
  };
  return composeDashboardPageData(input);
}

const rowsFor = (data: ReturnType<typeof compose>, id: string) => ({
  due: [...data.earlier, ...data.today]
    .filter((card) => card.medicationId === id)
    .flatMap((card) => card.rows.map((row) => row.expectedTime)),
  later: data.later.filter((row) => row.medicationId === id).map((row) => row.expectedTime),
});

describe("the dashboard composer and a paused medication", () => {
  it("control: out of stock but not paused, it is still due and still upcoming", () => {
    const data = compose({ inventoryCount: 0 });

    expect(rowsFor(data, "elv")).toEqual({ due: [thu("08:00")], later: [thu("20:00")] });
    expect(data.status).toMatchObject({ kind: "due", dueCount: 1, totalToday: 2 });
    expect(data.stockPause).toEqual({
      outOfStock: [{ medicationId: "elv", name: "Elvanse" }],
      paused: [],
    });
  });

  it("paused, it has no Due, Earlier or Later row and adds nothing to today's counts", () => {
    const data = compose({ inventoryCount: 0, pausedAt: PAUSED_AT });

    expect(rowsFor(data, "elv")).toEqual({ due: [], later: [] });
    expect(data.earlier).toEqual([]);
    expect(data.status).toMatchObject({
      kind: "none-today",
      dueCount: 0,
      doneToday: 0,
      totalToday: 0,
    });
    expect(data.stockPause).toEqual({
      outOfStock: [],
      paused: [{ medicationId: "elv", name: "Elvanse" }],
    });
  });

  it("paused, none of its slots arms the refresh: the page next changes at midnight", () => {
    // Unpaused, the 20:00 slot would reload the page at 19:00 to enter due-now.
    expect(compose({ inventoryCount: 0 }).nextRefreshAt).toBe(thu("19:00"));
    expect(compose({ inventoryCount: 0, pausedAt: PAUSED_AT }).nextRefreshAt).toBe(
      "2026-04-17T00:00:00.000Z",
    );
  });

  it("a stale flag with stock on hand pauses nothing", () => {
    const data = compose({ inventoryCount: 12, pausedAt: PAUSED_AT });

    expect(rowsFor(data, "elv")).toEqual({ due: [thu("08:00")], later: [thu("20:00")] });
    expect(data.stockPause).toEqual({ outOfStock: [], paused: [] });
  });

  it("paused, it stays in the Quick log list and a dose taken anyway still reaches Done", () => {
    const med = makeMed({ id: "elv", name: "Elvanse", inventoryCount: 0, pausedAt: PAUSED_AT });
    const data = compose(
      { inventoryCount: 0, pausedAt: PAUSED_AT },
      { doses: [dose("d1", med, thu("09:15"))] },
    );

    expect(data.medications.map((m) => m.id)).toEqual(["elv"]);
    expect(data.done.map((row) => row.dose.id)).toEqual(["d1"]);
  });

  it("pauses only itself: a neighbour's rows and counts are unchanged", () => {
    const vitd = makeMed({ id: "vitd", name: "Vitamin D", sortOrder: 1 });
    const data = compose(
      { inventoryCount: 0, pausedAt: PAUSED_AT },
      { meds: [vitd], schedules: [schedule(vitd, "fixed_time", "09:00")] },
    );

    expect(rowsFor(data, "vitd")).toEqual({ due: [thu("09:00")], later: [] });
    expect(data.status).toMatchObject({ kind: "due", dueCount: 1, totalToday: 1 });
  });

  it("names only scheduled medications: an as-needed one has nothing for a pause to stop", () => {
    const prn = makeMed({ id: "ibu", name: "Ibuprofen", inventoryCount: 0, sortOrder: 1 });
    const data = compose(
      { inventoryCount: 0 },
      { meds: [prn], schedules: [schedule(prn, "prn", null)] },
    );

    expect(data.stockPause.outOfStock).toEqual([{ medicationId: "elv", name: "Elvanse" }]);
  });
});
