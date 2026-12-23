// The one client path for a "pause until restocked" or "resume" form
// (`createStockPauseForm`). Its actions live on /medications and are posted
// from the dashboard and the medication's own page too, where enhance's
// `update()` would drop the result, so it reloads and reports by hand.
// Driven directly: the SubmitFunction is called with what SvelteKit passes.
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ActionResult } from "@sveltejs/kit";

const h = vi.hoisted(() => ({
  invalidateAll: vi.fn(async () => {}),
  applyAction: vi.fn(async () => {}),
  showToast: vi.fn(),
}));

vi.mock("$app/forms", () => ({ applyAction: h.applyAction }));
vi.mock("$app/navigation", () => ({ invalidateAll: h.invalidateAll }));
vi.mock("$components/ui/Toast.svelte", () => ({ showToast: h.showToast }));

import {
  createStockPauseForm,
  stockPauseToast,
} from "$lib/components/stock-pause/stock-pause-form.svelte";

type Form = ReturnType<typeof createStockPauseForm>;

/** Start a submit; returns the callback SvelteKit calls with the result, and `cancel`. */
async function start(form: Form) {
  const cancel = vi.fn();
  const callback = await form.submit({ cancel } as never);
  return { cancel, finish: (result: ActionResult) => callback?.({ result } as never) };
}

const success = (data: Record<string, unknown>): ActionResult => ({
  type: "success",
  status: 200,
  data,
});

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '<h1 tabindex="-1">Medications</h1>';
});

describe("stockPauseToast", () => {
  it.each([
    ["paused", 1, "Elvanse", "Elvanse paused until restocked"],
    ["paused", 1, undefined, "1 medication paused until restocked"],
    ["paused", 3, undefined, "3 medications paused until restocked"],
    ["paused", 0, undefined, "Nothing is out of stock to pause."],
    ["resumed", 1, "Elvanse", "Elvanse resumed"],
    // Already resumed by a restock: still true, and not an error.
    ["resumed", 0, "Elvanse", "Elvanse resumed"],
    ["resumed", 2, undefined, "2 medications resumed"],
    ["resumed", 0, undefined, "Nothing was paused."],
  ] as const)("%s ×%s (%s) → %s", (outcome, count, name, expected) => {
    expect(stockPauseToast(outcome, count, name)).toBe(expected);
  });
});

describe("createStockPauseForm", () => {
  it("reloads the page, then says what happened, and is pending only in between", async () => {
    const form = createStockPauseForm(() => "Elvanse");
    const { cancel, finish } = await start(form);
    expect(form.pending).toBe(true);
    expect(cancel).not.toHaveBeenCalled();

    await finish(success({ stockPause: "paused", count: 1 }));

    expect(h.invalidateAll).toHaveBeenCalledTimes(1);
    expect(h.showToast).toHaveBeenCalledWith("Elvanse paused until restocked");
    // The reload comes first, so the toast describes the page the user sees.
    expect(h.invalidateAll.mock.invocationCallOrder[0]).toBeLessThan(
      h.showToast.mock.invocationCallOrder[0],
    );
    expect(form.pending).toBe(false);
  });

  it("refuses a second press while the first is in flight", async () => {
    const form = createStockPauseForm();
    const first = await start(form);

    const second = await start(form);

    expect(second.cancel).toHaveBeenCalledTimes(1);
    await first.finish(success({ stockPause: "resumed", count: 2 }));
    expect(h.showToast).toHaveBeenCalledTimes(1);
    expect(h.showToast).toHaveBeenCalledWith("2 medications resumed");
  });

  it("shows a refusal's own words as an error, and still reloads the stale page", async () => {
    const form = createStockPauseForm(() => "Elvanse");
    const { finish } = await start(form);

    await finish({
      type: "failure",
      status: 409,
      data: { error: "Only a medication with no stock left can be paused." },
    });

    expect(h.showToast).toHaveBeenCalledWith(
      "Only a medication with no stock left can be paused.",
      "error",
    );
    expect(h.invalidateAll).toHaveBeenCalledTimes(1);
    expect(form.pending).toBe(false);
  });

  it("reports a crashed action rather than going quiet", async () => {
    const form = createStockPauseForm();
    const { finish } = await start(form);

    await finish({ type: "error", status: 500, error: { message: "Internal Error" } });

    expect(h.showToast).toHaveBeenCalledTimes(1);
    expect(h.showToast.mock.calls[0][1]).toBe("error");
    expect(form.pending).toBe(false);
  });

  it("follows a redirect (an expired session) instead of reloading", async () => {
    const form = createStockPauseForm();
    const { finish } = await start(form);
    const redirect: ActionResult = { type: "redirect", status: 303, location: "/auth/login" };

    await finish(redirect);

    expect(h.applyAction).toHaveBeenCalledWith(redirect);
    expect(h.invalidateAll).not.toHaveBeenCalled();
    expect(h.showToast).not.toHaveBeenCalled();
  });

  it("parks focus on the page heading when the pressed control went with the reload", async () => {
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    const form = createStockPauseForm();
    const { finish } = await start(form);
    // The reload replaces the offer with the paused note: the button is gone.
    h.invalidateAll.mockImplementationOnce(async () => button.remove());

    await finish(success({ stockPause: "paused", count: 1 }));

    expect(document.activeElement).toBe(document.querySelector("h1"));
  });

  it("leaves focus alone when the control is still there", async () => {
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    const form = createStockPauseForm();
    const { finish } = await start(form);

    await finish(success({ stockPause: "resumed", count: 1 }));

    expect(document.activeElement).toBe(button);
  });
});
