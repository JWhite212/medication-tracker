// @vitest-environment node
//
// What "pause until restocked" looks like: the medications card's chip and
// toggle, the Refills row's label, the medication page's control and the
// bulk notice. `node` is load-bearing: see
// tests/unit/medication-card-targets-ssr.test.ts's header.
import { describe, it, expect, vi } from "vitest";
import { render } from "svelte/server";

// The forms use:enhance, which is SvelteKit client runtime and not what this
// asserts. The submit path is driven in stock-pause-form.test.ts.
vi.mock("$app/forms", () => ({ enhance: () => ({ destroy() {} }), applyAction: vi.fn() }));
vi.mock("$app/navigation", () => ({ invalidateAll: vi.fn(), goto: vi.fn() }));

import MedicationCard from "../../src/lib/components/MedicationCard.svelte";
import RefillsCard from "../../src/lib/components/RefillsCard.svelte";
import StockPauseNotice from "../../src/lib/components/StockPauseNotice.svelte";
import MedicationPage from "../../src/routes/(app)/medications/[id]/+page.svelte";
import ListPage from "../../src/routes/(app)/medications/+page.svelte";
import type { Medication, MedicationWithStats, RefillForecastEntry } from "$lib/types";
import { BASE_MEDICATION_ROW } from "./fixtures/medication-row";
import { doseWriteContext } from "./helpers/dashboard-context";
import { expectAxeClean, ssrDocument } from "./helpers/axe-ssr";
import { accessibleName, hiddenFields, textOf } from "./helpers/dom-names";
import { preferencesFixture } from "./helpers/preferences-fixture";

const PAUSED_AT = new Date("2026-04-30T10:00:00.000Z");

type Listed = MedicationWithStats & {
  sparkline: number[];
  refillSeverity: "critical" | "warning" | "watch" | "ok";
};
type Stock = Pick<Medication, "inventoryCount" | "pausedAt">;

function card(stock: Stock): Document {
  const medication: Listed = {
    ...BASE_MEDICATION_ROW,
    lowInventoryEpisodeAt: null,
    lastTakenAt: null,
    weeklyDoseCount: 14,
    avgDailyConsumption: 2,
    daysUntilRefill: stock.inventoryCount === null ? null : Math.floor(stock.inventoryCount / 3),
    expectedDailyDoses: 3,
    sparkline: [],
    refillSeverity: stock.inventoryCount === 0 ? "critical" : "ok",
    ...stock,
  };
  return ssrDocument(
    render(MedicationCard, {
      props: { medication, timezone: "UTC", timeFormat: "24h", timeSinceDaysFromHours: 48 },
      context: doseWriteContext(),
    }).body,
  );
}

/** The card's pause or resume form, if it drew one. */
const toggle = (doc: Document) =>
  doc.querySelector<HTMLFormElement>('form[action^="/medications?/"]');

describe("the medications card", () => {
  it("offers nothing while there is stock, even with a stale pause on the row", () => {
    for (const stock of [
      { inventoryCount: 30, pausedAt: null },
      { inventoryCount: 30, pausedAt: PAUSED_AT },
      { inventoryCount: null, pausedAt: null },
    ]) {
      const doc = card(stock);
      expect(toggle(doc), JSON.stringify(stock)).toBeNull();
      expect(doc.querySelector("[data-paused-chip]"), JSON.stringify(stock)).toBeNull();
    }
  });

  it("out of stock: a Pause control posting this medication to ?/pause, and no Paused chip", () => {
    const doc = card({ inventoryCount: 0, pausedAt: null });
    const form = toggle(doc)!;

    expect(form.getAttribute("action")).toBe("/medications?/pause");
    expect(form.getAttribute("method")).toBe("POST");
    expect(hiddenFields(form)).toEqual({ medicationId: "m1" });
    const button = form.querySelector("button")!;
    expect(button.getAttribute("type")).toBe("submit");
    expect(button.getAttribute("aria-label")).toBe("Pause Paracetamol until restocked");
    expect(textOf(button.querySelector('[data-part="label"]')!)).toBe("Pause");
    expect(doc.querySelector("[data-paused-chip]")).toBeNull();
  });

  it("paused: a neutral Paused chip, and the control becomes Resume posting to ?/resume", () => {
    const doc = card({ inventoryCount: 0, pausedAt: PAUSED_AT });
    const form = toggle(doc)!;

    expect(form.getAttribute("action")).toBe("/medications?/resume");
    expect(hiddenFields(form)).toEqual({ medicationId: "m1" });
    expect(form.querySelector("button")!.getAttribute("aria-label")).toBe("Resume Paracetamol");
    const chip = doc.querySelector("[data-paused-chip]")!;
    expect(textOf(chip)).toBe("Paused");
    // Neutral: pausing is a current state, not a warning.
    expect(chip.className).not.toMatch(/warning|danger|success/);
    // The amber stock chip is still there: it still needs restocking.
    expect(doc.querySelector("[data-stock-chip]")).not.toBeNull();
  });

  it("gives the toggle a 44px target, like Log above it", () => {
    const button = toggle(card({ inventoryCount: 0, pausedAt: null }))!.querySelector("button")!;
    expect([...button.classList]).toContain("h-11");
  });

  it("keeps both controls out of the card link, so neither is nested in an <a>", async () => {
    const doc = card({ inventoryCount: 0, pausedAt: PAUSED_AT });
    expect(doc.querySelector("a form, a button")).toBeNull();
    await expectAxeClean(doc, ["nested-interactive", "button-name"]);
  });
});

describe("the Refills row", () => {
  const entry = (overrides: Partial<RefillForecastEntry>): RefillForecastEntry => ({
    medicationId: "m1",
    medicationName: "Elvanse",
    colour: "#ff0000",
    inventoryCount: 0,
    inventoryAlertThreshold: null,
    dailyRate: 1,
    daysUntilRefill: 0,
    severity: "critical",
    ...overrides,
  });
  const row = (e: RefillForecastEntry) =>
    ssrDocument(render(RefillsCard, { props: { entries: [e] } }).body).querySelector("a")!;

  it("still lists a paused medication, with its stock label, and says it is paused", () => {
    const a = row(entry({ paused: true }));

    expect(textOf(a.querySelector("[data-paused]")!)).toBe("Paused");
    expect(accessibleName(a)).toBe("Elvanse Paused Reorder soon · Out today");
  });

  it("says nothing about pausing otherwise", () => {
    expect(row(entry({ paused: false })).querySelector("[data-paused]")).toBeNull();
    expect(row(entry({})).querySelector("[data-paused]")).toBeNull();
  });
});

describe("the bulk notice", () => {
  const notice = (summary: Parameters<typeof render<typeof StockPauseNotice>>[1]) =>
    ssrDocument(render(StockPauseNotice, summary).body);
  const elvanse = { medicationId: "elv", name: "Elvanse" };
  const sertraline = { medicationId: "ser", name: "Sertraline" };
  const vitd = { medicationId: "vitd", name: "Vitamin D" };

  it("renders nothing when nothing is out of stock or paused", () => {
    const html = render(StockPauseNotice, {
      props: { summary: { outOfStock: [], paused: [] } },
    }).body;
    expect(ssrDocument(html).querySelector("[data-stock-pause-notice]")).toBeNull();
    expect(ssrDocument(html).querySelector("form")).toBeNull();
  });

  it("names one out-of-stock medication and offers to pause it", () => {
    const doc = notice({ props: { summary: { outOfStock: [elvanse], paused: [] } } });
    const alert = doc.querySelector('[role="note"]')!;

    expect(textOf(alert)).toContain("Elvanse is out of stock");
    expect(textOf(alert)).toContain("Pause it to stop showing doses as due");
    const form = doc.querySelector("form")!;
    expect(form.getAttribute("action")).toBe("/medications?/pauseOutOfStock");
    expect(textOf(form.querySelector('[data-part="label"]')!)).toBe("Pause until restocked");
    expect(doc.querySelectorAll("form")).toHaveLength(1);
  });

  it("counts and lists several, and one press covers them all", () => {
    const doc = notice({
      props: { summary: { outOfStock: [elvanse, sertraline, vitd], paused: [] } },
    });
    const text = textOf(doc.querySelector('[role="note"]')!);

    expect(text).toContain("3 medications are out of stock");
    expect(text).toContain("Elvanse, Sertraline and Vitamin D.");
    expect(text).toContain("Pause them");
    expect(doc.querySelectorAll("form")).toHaveLength(1);
  });

  it("says what is paused, what that means and how it ends, with a way back", () => {
    const doc = notice({ props: { summary: { outOfStock: [], paused: [elvanse] } } });
    const text = textOf(doc.querySelector('[role="note"]')!);

    expect(text).toContain("Elvanse is paused until restocked");
    expect(text).toContain("No doses show as due and no dose reminders are sent.");
    expect(text).toContain("It resumes when you record new stock.");
    const form = doc.querySelector("form")!;
    expect(form.getAttribute("action")).toBe("/medications?/resumePaused");
    expect(textOf(form.querySelector('[data-part="label"]')!)).toBe("Resume now");
  });

  it("shows both notes at once, neutral and never an alert", () => {
    const doc = notice({
      props: { summary: { outOfStock: [vitd], paused: [elvanse, sertraline] } },
    });

    expect(doc.querySelectorAll('[role="note"]')).toHaveLength(2);
    expect(doc.querySelector('[role="alert"]')).toBeNull();
    const text = textOf(doc.body);
    expect(text).toContain("2 medications are paused until restocked");
    expect(text).toContain("Elvanse and Sertraline.");
    expect(text).toContain("Resume all now");
    expect(doc.body.innerHTML).not.toMatch(/\b(?:text|bg|border)-(?:warning|danger|success)\b/);
  });
});

describe("the medication's own page", () => {
  const user = {
    id: "u1",
    email: "person@example.com",
    name: "Test Person",
    avatarUrl: null,
    timezone: "UTC",
    twoFactorEnabled: false,
    emailVerified: true,
  };
  const preferences = {
    ...preferencesFixture,
    accentColor: "#6366f1",
    theme: "system",
    // Pinned, so the "since when" line below is this account's own format.
    dateFormat: "DD/MM/YYYY",
    timeFormat: "24h",
    lowInventoryPushAlerts: true,
    exportFormat: "csv",
    updatedAt: new Date("2026-08-01T00:00:00Z"),
  };

  it("the list page offers one pause for everything out of stock, as-needed ones included", () => {
    const listed = (overrides: Partial<Listed>): Listed => ({
      ...BASE_MEDICATION_ROW,
      lowInventoryEpisodeAt: null,
      pausedAt: null,
      lastTakenAt: null,
      weeklyDoseCount: 0,
      avgDailyConsumption: 0,
      daysUntilRefill: null,
      expectedDailyDoses: null,
      sparkline: [],
      refillSeverity: "ok",
      ...overrides,
    });
    const doc = ssrDocument(
      render(ListPage, {
        props: {
          data: {
            user,
            preferences,
            medications: [
              listed({ id: "a", name: "Elvanse", inventoryCount: 0 }),
              listed({ id: "b", name: "Ibuprofen", inventoryCount: 0, scheduleType: "prn" }),
              listed({ id: "c", name: "Sertraline", inventoryCount: 0, pausedAt: PAUSED_AT }),
              listed({ id: "d", name: "Vitamin D", inventoryCount: 40 }),
            ],
            archived: [],
          },
        },
        context: doseWriteContext(),
      }).body,
    );
    const notice = doc.querySelector("[data-stock-pause-notice]")!;

    expect(textOf(notice)).toContain("2 medications are out of stock");
    expect(textOf(notice)).toContain("Elvanse and Ibuprofen.");
    expect(textOf(notice)).toContain("Sertraline is paused until restocked");
    expect(textOf(notice)).not.toContain("Vitamin D");
    expect(notice.querySelector('form[action="/medications?/pauseOutOfStock"]')).not.toBeNull();
    expect(notice.querySelector('form[action="/medications?/resumePaused"]')).not.toBeNull();
  });

  function page(overrides: Partial<Medication>): Document {
    const medication: Medication = {
      ...BASE_MEDICATION_ROW,
      lowInventoryEpisodeAt: null,
      pausedAt: null,
      ...overrides,
    };
    return ssrDocument(
      render(MedicationPage, {
        props: {
          data: { user, preferences, medication, schedules: [], inventoryHistory: [] },
          form: null,
        },
        context: doseWriteContext(),
      }).body,
    );
  }
  const pauseForm = (doc: Document) =>
    doc.querySelector<HTMLFormElement>('form[action^="/medications?/"]');

  it("offers nothing while there is stock, or once the medication is archived", () => {
    expect(pauseForm(page({ inventoryCount: 30 }))).toBeNull();
    expect(pauseForm(page({ inventoryCount: null }))).toBeNull();
    expect(pauseForm(page({ inventoryCount: 0, isArchived: true }))).toBeNull();
  });

  it("out of stock: says doses are still due and offers the pause", () => {
    const doc = page({ inventoryCount: 0 });
    const form = pauseForm(doc)!;

    expect(form.getAttribute("action")).toBe("/medications?/pause");
    expect(hiddenFields(form)).toEqual({ medicationId: "m1" });
    expect(textOf(form.querySelector('[data-part="label"]')!)).toBe("Pause until restocked");
    const note = form.closest('[role="note"]')!;
    expect(textOf(note)).toContain("Out of stock");
    expect(textOf(note)).toContain("Doses still show as due and dose reminders are still sent.");
  });

  it("paused: says since when, in the account's date and time format, and offers Resume", () => {
    const doc = page({ inventoryCount: 0, pausedAt: PAUSED_AT });
    const form = pauseForm(doc)!;

    expect(form.getAttribute("action")).toBe("/medications?/resume");
    expect(textOf(form.querySelector('[data-part="label"]')!)).toBe("Resume now");
    const note = textOf(form.closest('[role="note"]')!);
    expect(note).toContain("Paused until restocked");
    expect(note).toContain("Paused on 30 Apr 2026, 10:00.");
    expect(note).toContain("It resumes when you record new stock.");
  });
});
