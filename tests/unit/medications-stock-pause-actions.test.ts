// The four "pause until restocked" form actions on /medications. The writers
// they call are tested against a real database in
// tests/unit/pg/stock-pause.test.ts; this holds what each action tells the
// page: the success shape `createStockPauseForm` reads, and a refusal as
// `fail(..., { error })`, the shape `actionErrorMessage` reads. The anonymous
// 401s are in app-action-auth-guard.test.ts.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  pauseMedicationForStock: vi.fn(),
  pauseAllOutOfStock: vi.fn(),
  resumeMedications: vi.fn(),
}));

vi.mock("$lib/server/db", async () => (await import("./helpers/fake-db")).unusedDb);
vi.mock("$lib/server/stock-pause", () => h);

const { actions } = await import("../../src/routes/(app)/medications/+page.server");

function event(fields: Record<string, string> = {}) {
  const body = new URLSearchParams(fields);
  return {
    request: new Request("http://x/medications", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    }),
    locals: { user: { id: "u1", timezone: "UTC" } },
    params: {},
    url: new URL("http://x/medications"),
  } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("?/pause", () => {
  it("pauses the named medication for the signed-in user", async () => {
    h.pauseMedicationForStock.mockResolvedValue(true);

    const result = await actions.pause(event({ medicationId: "m1" }));

    expect(h.pauseMedicationForStock).toHaveBeenCalledWith("u1", "m1");
    expect(result).toEqual({ stockPause: "paused", count: 1 });
  });

  it("answers 409 with a reason when the medication cannot be paused", async () => {
    // Restocked, archived or already paused somewhere else: the page was stale.
    h.pauseMedicationForStock.mockResolvedValue(false);

    const result = await actions.pause(event({ medicationId: "m1" }));

    expect(result).toMatchObject({
      status: 409,
      data: { error: "Only a medication with no stock left can be paused." },
    });
  });

  it("answers 400 without a medication id, and pauses nothing", async () => {
    const result = await actions.pause(event());

    expect(result).toMatchObject({ status: 400 });
    expect(h.pauseMedicationForStock).not.toHaveBeenCalled();
  });
});

describe("?/resume", () => {
  it("resumes the named medication only", async () => {
    h.resumeMedications.mockResolvedValue(1);

    const result = await actions.resume(event({ medicationId: "m1" }));

    expect(h.resumeMedications).toHaveBeenCalledWith("u1", "m1");
    expect(result).toEqual({ stockPause: "resumed", count: 1 });
  });

  it("is not a failure when it was already resumed", async () => {
    h.resumeMedications.mockResolvedValue(0);

    expect(await actions.resume(event({ medicationId: "m1" }))).toEqual({
      stockPause: "resumed",
      count: 0,
    });
  });

  it("answers 400 without a medication id rather than resuming everything", async () => {
    // `resumeMedications(userId)` with no id resumes them all.
    const result = await actions.resume(event());

    expect(result).toMatchObject({ status: 400 });
    expect(h.resumeMedications).not.toHaveBeenCalled();
  });
});

describe("the bulk actions", () => {
  it("?/pauseOutOfStock pauses every out-of-stock medication and reports how many", async () => {
    h.pauseAllOutOfStock.mockResolvedValue(3);

    expect(await actions.pauseOutOfStock(event())).toEqual({ stockPause: "paused", count: 3 });
    expect(h.pauseAllOutOfStock).toHaveBeenCalledWith("u1");
  });

  it("?/resumePaused resumes every paused medication, with no id", async () => {
    h.resumeMedications.mockResolvedValue(2);

    expect(await actions.resumePaused(event())).toEqual({ stockPause: "resumed", count: 2 });
    expect(h.resumeMedications).toHaveBeenCalledWith("u1");
  });
});
