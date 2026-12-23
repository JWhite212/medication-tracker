// @vitest-environment node
//
// Node, not the suite's jsdom default: under jsdom vite resolves `svelte` to
// its client entry and `render()` from `svelte/server` throws. Same reason as
// tests/unit/analytics-page-ssr.test.ts.
import { describe, it, expect } from "vitest";
import type { ComponentProps } from "svelte";
import { render } from "svelte/server";
import Page from "../../src/routes/(app)/analytics/+page.svelte";
import { ssrDocument, runAxe, evaluatedRules } from "./helpers/axe-ssr";
import { textOf } from "./helpers/dom-names";
import { STATUS_TOKEN } from "./helpers/status-token";
import { preferencesFixture } from "./helpers/preferences-fixture";
import { emptyDetail, seriesDay } from "./helpers/analytics-detail-fixture";
import { toneClass } from "$lib/utils/status-tone";

type Data = ComponentProps<typeof Page>["data"];
type Detail = Data["detail"];

const user = {
  id: "u1",
  email: "person@example.com",
  name: "Test Person",
  avatarUrl: null,
  timezone: "UTC",
  twoFactorEnabled: false,
  emailVerified: true,
};

const base = {
  user,
  preferences: { ...preferencesFixture, timeFormat: "24h", dateFormat: "DD/MM/YYYY" },
  insights: [],
  medications: [{ id: "m1", name: "Ramipril", colour: "#3b82f6", isArchived: false }],
  selectedMedIds: [],
  period: 30,
  from: "",
  to: "",
  streak: 3,
  avgAdherence: 80,
  totalDoses: 12,
  trends: {
    adherence: { direction: "flat", percent: 0 },
    doses: { direction: "flat", percent: 0 },
    perMedication: [],
  },
  dailyAdherence: [
    seriesDay("2026-10-01", 1, 1),
    seriesDay("2026-10-02", 0, 0),
    seriesDay("2026-10-03", 2, 1),
  ],
  dailyCounts: [],
  medStats: [],
  statusBreakdown: { takenEvents: 0, skippedEvents: 0, missedEvents: 0, expectedTotal: 0 },
  dayOfWeek: [],
  hourly: [],
  scheduledHours: [],
  scheduleVariance: null,
  sideEffects: { frequency: [], byMedication: [] },
};

const weekGrid = emptyDetail.weekGrid.map((row) => [...row]);
weekGrid[1][8] = 4;
weekGrid[3][20] = 1;

const fullDetail: Detail = {
  ...emptyDetail,
  adherenceApplies: true,
  hasPrevious: true,
  comparison: [
    { key: "doses", label: "Doses taken", unit: "count", current: 12, previous: 9 },
    { key: "adherence", label: "Average adherence", unit: "percent", current: 80, previous: 84 },
    { key: "active-days", label: "Days with a dose", unit: "count", current: 2, previous: 2 },
    { key: "skipped", label: "Doses skipped", unit: "count", current: 1, previous: 0 },
    { key: "side-effects", label: "Side effects logged", unit: "count", current: 0, previous: 0 },
  ],
  runs: {
    totalDays: 3,
    activeDays: 2,
    longestStreak: { days: 1, fromKey: "2026-10-01", toKey: "2026-10-01" },
    longestBreak: { days: 1, fromKey: "2026-10-02", toKey: "2026-10-02" },
  },
  weekdayAdherence: emptyDetail.weekdayAdherence.map((d) =>
    d.dayOfWeek === 4 ? { ...d, adherence: 100, days: 1 } : d,
  ),
  skipsByWeekday: [0, 1, 0, 0, 0, 0, 0],
  weekGrid,
  timing: {
    sampleSize: 10,
    medianOffsetMinutes: 12,
    onTimeCount: 6,
    buckets: [
      { key: "early-60", label: "Over 1h early", count: 0 },
      { key: "early", label: "15–60 min early", count: 1 },
      { key: "on-time", label: "Within 15 min", count: 6 },
      { key: "late", label: "15–60 min late", count: 2 },
      { key: "late-60", label: "Over 1h late", count: 1 },
    ],
    perMedication: { m1: { sampleSize: 10, medianOffsetMinutes: 12 } },
  },
  medications: [
    {
      medicationId: "m1",
      medicationName: "Ramipril",
      colour: "#3b82f6",
      isArchived: false,
      kind: "scheduled",
      takenEvents: 10,
      scoredTakenEvents: 10,
      takenQuantity: 10,
      skippedEvents: 1,
      expectedTotal: 12,
      missedEvents: 1,
      adherence: 83.3,
      activeDays: 2,
      firstTakenAt: new Date("2026-10-01T08:00:00Z"),
      lastTakenAt: new Date("2026-10-03T08:12:00Z"),
      longestIntervalMs: 48 * 3_600_000,
      medianIntervalMs: 24 * 3_600_000,
      timing: { sampleSize: 10, medianOffsetMinutes: 12 },
      sideEffectCount: 0,
      spark: [1, 0, 1],
    },
    {
      medicationId: "m2",
      medicationName: "Paracetamol",
      colour: "#64748b",
      isArchived: true,
      kind: "as-needed",
      takenEvents: 2,
      scoredTakenEvents: 2,
      takenQuantity: 4,
      skippedEvents: 0,
      expectedTotal: null,
      missedEvents: null,
      adherence: null,
      activeDays: 1,
      firstTakenAt: new Date("2026-10-01T10:00:00Z"),
      lastTakenAt: new Date("2026-10-01T18:00:00Z"),
      longestIntervalMs: 8 * 3_600_000,
      medianIntervalMs: 8 * 3_600_000,
      timing: null,
      sideEffectCount: 0,
      spark: [2, 0, 0],
    },
  ],
  asNeeded: [
    {
      medicationId: "m2",
      medicationName: "Paracetamol",
      colour: "#64748b",
      takenEvents: 2,
      takenQuantity: 4,
      activeDays: 1,
      perWeek: null,
      previousTaken: 5,
      lastTakenAt: new Date("2026-10-01T18:00:00Z"),
      spark: [2, 0, 0],
    },
  ],
  stock: [
    {
      medicationId: "m1",
      medicationName: "Ramipril",
      colour: "#3b82f6",
      currentCount: 18,
      refills: 1,
      refillUnits: 28,
      lastRefillAt: new Date("2026-10-02T09:00:00Z"),
      adjustments: 0,
      dosesDeducted: 10,
      levels: [0, 28, 27, 18],
    },
  ],
  activity: [
    {
      id: "dose:d1",
      at: new Date("2026-10-03T08:12:00Z"),
      kind: "taken",
      medicationName: "Ramipril",
      colour: "#3b82f6",
      quantity: 2,
    },
    {
      id: "stock:e1",
      at: new Date("2026-10-02T09:00:00Z"),
      kind: "refill",
      medicationName: "Ramipril",
      colour: "#3b82f6",
      quantity: 28,
    },
  ],
};

function page(over: Record<string, unknown>) {
  const html = render(Page, { props: { data: { ...base, ...over } as unknown as Data } }).body;
  return { html, doc: ssrDocument(html) };
}

const headings = (doc: Document) => [...doc.querySelectorAll("h2")].map(textOf);
const navLinks = (doc: Document) =>
  [...doc.querySelectorAll('nav[aria-label="Analytics sections"] a')].map((a) => [
    textOf(a),
    a.getAttribute("href"),
  ]);
const cardOf = (doc: Document, heading: string) =>
  [...doc.querySelectorAll("h2")].find((h) => textOf(h) === heading)!.closest("div.rounded-xl")!;

describe("the analytics page with every detail section", () => {
  const { html, doc } = page({ detail: fullDetail });

  it("renders each new section under its own heading, after the existing ones", () => {
    expect(headings(doc)).toEqual([
      "Activity (last 30 days)",
      "Per-Medication Adherence (30 days)",
      "Compared with the previous period",
      "Adherence over time",
      "Consistency",
      "Day of Week Distribution",
      "Time of Day Distribution",
      "Week at a glance",
      "Timing against schedule",
      "Medication detail",
      "As-needed use",
      "Stock and refills",
      "Recent activity",
    ]);
  });

  it("links to every section that is on the page, and each link has a target", () => {
    const links = navLinks(doc);
    expect(links.map(([label]) => label)).toEqual([
      "Activity",
      "Adherence",
      "Compare",
      "Over time",
      "Consistency",
      "Patterns",
      "Timing",
      "Medications",
      "As needed",
      "Stock",
      "Recent",
    ]);
    for (const [label, href] of links) {
      expect(doc.querySelector(`h2[id="${href!.slice(1)}"]`), String(label)).not.toBeNull();
    }
  });

  it("reports a change as a signed number in the neutral ink", () => {
    const rows = [...cardOf(doc, "Compared with the previous period").querySelectorAll("tbody tr")];
    expect(rows.map((r) => [...r.children].map(textOf))).toEqual([
      ["Doses taken", "12", "9", "+3"],
      ["Average adherence", "80%", "84%", "−4 pts"],
      ["Days with a dose", "2", "2", "0"],
      ["Doses skipped", "1", "0", "+1"],
      ["Side effects logged", "0", "0", "0"],
    ]);
  });

  it("breaks the adherence line on the day nothing was scheduled", () => {
    const svg = cardOf(doc, "Adherence over time").querySelector("svg")!;
    expect(svg.getAttribute("aria-label")).toBe(
      "Daily adherence from 1 Oct to 3 Oct: lowest 50%, highest 100%, over 2 days with a dose due.",
    );
    // Two measured days either side of a gap: two dots, no line through 0.
    expect(svg.querySelectorAll("path[stroke-linecap='round'][stroke-width='5']")).toHaveLength(2);
    expect(svg.querySelectorAll("path[stroke-width='2']")).toHaveLength(0);
  });

  it("names the runs by their dates", () => {
    const card = cardOf(doc, "Consistency");
    const facts = [...card.querySelectorAll("dl > div")].map((d) => [...d.children].map(textOf));
    expect(facts).toEqual([
      ["Current streak", "3 days", "Days in a row with a dose"],
      // The fixture's today is in 2027, so last year's dates say so.
      ["Longest run", "1 day", "1 Oct 2026"],
      ["Days with a dose", "2 of 3", "Any medication"],
      ["Longest break", "1 day", "2 Oct 2026"],
    ]);
    const sameYear = page({ detail: { ...fullDetail, todayKey: "2026-10-04" } }).doc;
    const notes = [...cardOf(sameYear, "Consistency").querySelectorAll("dl > div")].map((d) =>
      textOf(d.children[2]),
    );
    expect(notes).toEqual(["Days in a row with a dose", "1 Oct", "Any medication", "2 Oct"]);
    expect(textOf(card)).toContain("Mon 1");
  });

  it("says under the weekday chart when a medication was left out of it", () => {
    const NOTE =
      "Medications taken every few days, with no set weekday, are left out of this chart.";
    expect(textOf(cardOf(doc, "Consistency"))).not.toContain(NOTE);

    const omitting = page({ detail: { ...fullDetail, weekdayAdherenceOmits: true } }).doc;
    expect(textOf(cardOf(omitting, "Consistency"))).toContain(NOTE);
  });

  it("describes timing in words, with each bucket's count and share", () => {
    const card = cardOf(doc, "Timing against schedule");
    expect(textOf(card)).toContain("12 min late");
    expect(textOf(card)).toContain("60%");
    expect([...card.querySelectorAll("li")].map((li) => textOf(li).replace(/\s+/g, " "))).toEqual([
      "Over 1h early 0 · 0%",
      "15–60 min early 1 · 10%",
      "Within 15 min 6 · 60%",
      "15–60 min late 2 · 20%",
      "Over 1h late 1 · 10%",
    ]);
  });

  it("gives an as-needed medication no adherence, missed or timing row", () => {
    const [scheduled, asNeeded] = [...cardOf(doc, "Medication detail").querySelectorAll("details")];
    const labels = (el: Element) => [...el.querySelectorAll("dt")].map(textOf);
    expect(labels(scheduled)).toEqual([
      "Doses taken",
      "Adherence",
      "Missed",
      "Skipped",
      "Days with a dose",
      "Last taken",
      "Typical gap",
      "Timing",
      "Side effects",
    ]);
    expect(labels(asNeeded)).toEqual([
      "Doses taken",
      "Skipped",
      "Days with a dose",
      "Last taken",
      "Typical gap",
      "Side effects",
    ]);
    const summary = textOf(asNeeded.querySelector("summary")!);
    expect(summary).toContain("As needed");
    expect(summary).toContain("Archived");
    expect(summary).not.toContain("%");
  });

  it("writes the stock history and the activity list as sentences", () => {
    expect(textOf(cardOf(doc, "Stock and refills"))).toContain(
      "1 refill (+28), last on 2 Oct 2026 · 10 taken from stock by doses",
    );
    const items = [...cardOf(doc, "Recent activity").querySelectorAll("li")].map((li) =>
      textOf(li).replace(/\s+/g, " "),
    );
    expect(items).toEqual(["Took Ramipril ×2 3 Oct, 8:12", "Refilled Ramipril (+28) 2 Oct, 9:00"]);
  });

  it("names the activity link for where it goes: /log lists doses only", () => {
    const link = cardOf(doc, "Recent activity").querySelector('a[href="/log"]')!;
    expect(textOf(link)).toBe("Dose history");
  });

  it("gives every non-empty week-grid cell as a table a keyboard can reach", () => {
    const details = cardOf(doc, "Week at a glance").querySelector("details")!;
    expect(textOf(details.querySelector("summary")!)).toBe("Show the counts as a table");
    const rows = [...details.querySelectorAll("tbody tr")].map((tr) =>
      [...tr.querySelectorAll("td")].map(textOf),
    );
    expect(rows).toEqual([
      ["Mon", "08:00", "4"],
      ["Wed", "20:00", "1"],
    ]);
  });

  // jsdom lays nothing out, so these hold the markup the phone layout depends
  // on. At 375px the cards are 279px wide: a 20rem floor hid Saturday, a 28rem
  // one hid the afternoon, and fixed 10px cells overflowed the grid by 13px.
  it("gives no chart a minimum width, so each one fits its card on a phone", () => {
    for (const heading of ["Day of Week Distribution", "Time of Day Distribution"]) {
      const row = cardOf(doc, heading).querySelector('div.flex[class*="gap-"]')!;
      expect(row.getAttribute("style") ?? "").not.toMatch(/min-width/);
      expect([...row.classList].filter((c) => /^min-w-/.test(c))).toEqual([]);
      expect(row.children.length).toBeGreaterThan(0);
      for (const column of row.children) expect([...column.classList]).toContain("min-w-0");
    }
    // flex-1 cells in a max-content box are 0px wide: the box must fill the card.
    const grid = cardOf(doc, "Week at a glance").querySelector('[role="img"]')!;
    expect([...grid.classList]).toContain("w-full");
    expect([...grid.classList]).not.toContain("w-max");
    const cell = grid.querySelector("div.h-4")!;
    expect([...cell.classList]).toEqual(expect.arrayContaining(["flex-1", "min-w-0"]));
    expect([...cell.classList]).not.toContain("w-2.5");
  });

  it("keeps a medication's figures beside its name, and the name box as wide as a chip", () => {
    const summary = cardOf(doc, "Medication detail").querySelector("summary")!;
    expect([...summary.classList]).not.toContain("flex-wrap");
    const [, names, figures, chevron] = [...summary.children];
    expect([...names.classList]).toEqual(
      expect.arrayContaining(["flex-wrap", "min-w-20", "flex-1"]),
    );
    // min-w-20, not min-w-0: the box stays as wide as a chip, which cannot
    // shrink, and the figures (no shrink-0) give way below that.
    expect([...names.children[0].classList]).toContain("wrap-anywhere");
    expect([...figures.classList]).toContain("text-right");
    expect([...figures.classList]).not.toContain("shrink-0");
    expect([...chevron.classList]).toContain("shrink-0");
  });

  it("makes the date inputs and the table disclosure 44px targets", () => {
    const inputs = [...doc.querySelectorAll('input[type="date"]')];
    expect(inputs).toHaveLength(2);
    for (const input of inputs) expect([...input.classList]).toContain("h-11");
    const summary = cardOf(doc, "Week at a glance").querySelector("summary")!;
    expect([...summary.classList]).toContain("py-3.5");
  });

  it("uses no status colour: every section reports and none judges", () => {
    expect(html.match(STATUS_TOKEN) ?? []).toEqual([]);
  });

  it("holds nothing focusable but links, buttons, inputs and summaries", () => {
    // Over the whole rendered page, not one selector. A tab stop is either a
    // natively focusable control or anything given a non-negative tabindex.
    const NATIVE = new Set(["a", "button", "input", "select", "textarea", "summary"]);
    const describeEl = (el: Element) =>
      `<${el.tagName.toLowerCase()} tabindex="${el.getAttribute("tabindex")}"> ${textOf(el).slice(0, 40)}`;

    // 1. No tab stop made by tabindex on anything else. tabindex="-1" (the
    //    h1, which is a focus target and not a tab stop) is allowed.
    const madeFocusable = [...doc.querySelectorAll("[tabindex]")].filter(
      (el) => Number(el.getAttribute("tabindex")) >= 0 && !NATIVE.has(el.tagName.toLowerCase()),
    );
    expect(madeFocusable.map(describeEl)).toEqual([]);

    // 2. No tabindex at all, even -1, on a picture or inside one: the charts
    //    and the week grid are images with a text alternative beside them,
    //    and a focusable cell would be a stop with no name and no action.
    const inPictures = [
      ...doc.querySelectorAll(
        'svg[tabindex], svg [tabindex], [role="img"][tabindex], [role="img"] [tabindex]',
      ),
    ];
    expect(inPictures.map(describeEl)).toEqual([]);
    // The week grid specifically, and proof the selector found it: 7 x 24 cells.
    const grid = cardOf(doc, "Week at a glance").querySelector('[role="img"]')!;
    const gridCells = [...grid.querySelectorAll("[title]")];
    expect(gridCells).toHaveLength(7 * 24);
    expect(gridCells.filter((cell) => cell.hasAttribute("tabindex"))).toEqual([]);

    // 3. Nothing focusable by other means.
    expect(
      doc.querySelectorAll(
        "[contenteditable], iframe, embed, object, audio[controls], video[controls], area[href]",
      ),
    ).toHaveLength(0);

    // 4. And the page does have tab stops, so the lists above are not empty
    //    because the document failed to parse.
    expect(doc.querySelectorAll("a[href], button, input, select, summary").length).toBeGreaterThan(
      5,
    );
    expect(doc.querySelector("h1")?.getAttribute("tabindex")).toBe("-1");
  });

  it("passes axe on names and ARIA", async () => {
    const rules = [
      "button-name",
      "link-name",
      "aria-allowed-attr",
      "aria-valid-attr-value",
      "role-img-alt",
      "summary-name",
      "th-has-data-cells",
    ];
    const results = await runAxe(doc, rules);
    expect(results.violations).toEqual([]);
    expect(evaluatedRules(results)).toEqual(new Set(rules));
  });
});

describe("the activity list and stock card at their edges", () => {
  const at = (iso: string) => ({ ...fullDetail.activity[0], id: iso, at: new Date(iso) });
  const times = (activity: unknown) =>
    [
      ...cardOf(
        page({ detail: { ...fullDetail, activity } }).doc,
        "Recent activity",
      ).querySelectorAll("time"),
    ].map((t) => textOf(t).replace(/\s+/g, " "));

  it("adds the year only when the listed events span more than one", () => {
    expect(times([at("2026-06-03T08:00:00Z"), at("2025-06-03T08:00:00Z")])).toEqual([
      "3 Jun 2026, 8:00",
      "3 Jun 2025, 8:00",
    ]);
    expect(times([at("2026-06-03T08:00:00Z"), at("2026-01-03T08:00:00Z")])).toEqual([
      "3 Jun, 8:00",
      "3 Jan, 8:00",
    ]);
  });

  it("reads the year in the account's timezone, not UTC", () => {
    // 23:30 UTC on 31 Dec is already 1 Jan in Auckland: both events are 2027 there.
    const { doc } = page({
      user: { ...user, timezone: "Pacific/Auckland" },
      detail: { ...fullDetail, activity: [at("2027-01-02T08:00:00Z"), at("2026-12-31T23:30:00Z")] },
    });
    const shown = [...cardOf(doc, "Recent activity").querySelectorAll("time")].map(textOf);
    expect(shown.join(" ")).not.toMatch(/20\d\d/);
  });

  it("says no NET change when the ledger's rows cancel out", () => {
    const stock = [
      {
        ...fullDetail.stock[0],
        refills: 0,
        refillUnits: 0,
        lastRefillAt: null,
        dosesDeducted: 0,
        levels: [10, 9, 10],
      },
    ];
    const card = cardOf(page({ detail: { ...fullDetail, stock } }).doc, "Stock and refills");
    expect(textOf(card)).toContain("No net stock change recorded in this period");
  });
});

describe("the comparison card's caption", () => {
  const caption = (comparisonWindow: Detail["comparisonWindow"]) =>
    textOf(
      cardOf(
        page({ detail: { ...fullDetail, comparisonWindow } }).doc,
        "Compared with the previous period",
      ).querySelector("p")!,
    );

  it("says a preset is full days plus today so far, against the full days before", () => {
    expect(caption({ kind: "preset", days: 30 })).toBe(
      "This period is the last 30 full days plus today so far. The previous period is the 30 full days before it.",
    );
  });

  it("says a custom range is compared with the same number of days before it", () => {
    expect(caption({ kind: "custom", days: 10 })).toBe(
      "The previous period is the 10 days before this range.",
    );
    expect(caption({ kind: "custom", days: 1 })).toBe(
      "The previous period is the 1 day before this range.",
    );
  });
});

describe("the medication detail rows at their edges", () => {
  const factOf = (over: Record<string, unknown>, label: string) => {
    const { doc } = page(over);
    const dt = [...cardOf(doc, "Medication detail").querySelectorAll("dt")].find(
      (el) => textOf(el) === label,
    )!;
    return [...dt.parentElement!.querySelectorAll("dd")].map(textOf);
  };
  const withMed = (med: Partial<Detail["medications"][number]>, todayKey = "2026-10-04") => ({
    detail: { ...fullDetail, todayKey, medications: [{ ...fullDetail.medications[0], ...med }] },
  });

  it("sets taken beside scheduled, never as a share of it", () => {
    // An extra dose on a finished day: eight scored against seven.
    const [, note] = factOf(
      withMed({ takenEvents: 8, scoredTakenEvents: 8, expectedTotal: 7, adherence: 100 }),
      "Adherence",
    );
    expect(note).toBe("8 taken · 7 scheduled");
  });

  it("prints the pair the percentage is scored on, and names today's dose beside it", () => {
    // Six of seven finished days taken, and this morning's dose logged. It
    // read "85.7% · 7 taken · 7 scheduled" beside "Missed 1".
    const [value, note] = factOf(
      withMed({
        takenEvents: 7,
        scoredTakenEvents: 6,
        expectedTotal: 7,
        adherence: 85.7,
        missedEvents: 1,
      }),
      "Adherence",
    );
    expect(value).toBe("85.7%");
    expect(note).toBe("6 taken · 7 scheduled · 1 more, counted once the day is over");
  });

  it("gives a refill its year only when it is not this year", () => {
    const stockOf = (todayKey: string) =>
      textOf(cardOf(page({ detail: { ...fullDetail, todayKey } }).doc, "Stock and refills"));
    expect(stockOf("2026-10-04")).toContain("last on 2 Oct ·");
    expect(stockOf("2027-01-02")).toContain("last on 2 Oct 2026 ·");
  });

  it("gives Last taken a year only when it is not this year", () => {
    expect(factOf(withMed({}, "2026-10-04"), "Last taken")[0]).toBe("3 Oct");
    expect(factOf(withMed({}, "2027-01-02"), "Last taken")[0]).toBe("3 Oct 2026");
  });

  it("reads both years in the account's timezone", () => {
    // 23:30 UTC on 31 Dec 2026 is already 1 Jan 2027 in Auckland.
    const med = withMed({ lastTakenAt: new Date("2026-12-31T23:30:00Z") }, "2027-01-02");
    expect(
      factOf({ ...med, user: { ...user, timezone: "Pacific/Auckland" } }, "Last taken")[0],
    ).toBe("1 Jan");
    expect(factOf(med, "Last taken")[0]).toBe("31 Dec 2026");
  });
});

describe("the stock card when doses were returned", () => {
  it("reads a negative net as doses returned, never as a negative number taken", () => {
    const stock = [
      { ...fullDetail.stock[0], refills: 0, refillUnits: 0, lastRefillAt: null, dosesDeducted: -1 },
    ];
    const text = textOf(
      cardOf(page({ detail: { ...fullDetail, stock } }).doc, "Stock and refills"),
    );
    expect(text).toContain("1 returned to stock by dose changes");
    expect(text).not.toContain("taken from stock");
    expect(text).not.toMatch(/[-−]1/);
  });
});

describe("the adherence trend across a new year", () => {
  const from = (start: number, length: number) =>
    Array.from({ length }, (_, i) =>
      seriesDay(new Date(start + i * 86_400_000).toISOString().slice(0, 10), 1, 1),
    );
  const trendOf = (dailyAdherence: unknown) =>
    cardOf(page({ dailyAdherence, detail: fullDetail }).doc, "Adherence over time");
  const axis = (card: Element) =>
    [...card.querySelectorAll('div[aria-hidden="true"]')].at(-1)!.querySelectorAll("span");

  it("shows the year in the name and on the axis when the first and last day differ in it", () => {
    // The 1y preset on 10 Dec 2026: 365 full days plus today.
    const card = trendOf(from(Date.UTC(2025, 11, 10), 366));
    expect(card.querySelector('svg[role="img"]')!.getAttribute("aria-label")).toMatch(
      /^Weekly adherence from 10 Dec 2025 to 10 Dec 2026: /,
    );
    const labels = [...axis(card)].map(textOf);
    expect(labels).toHaveLength(3);
    expect(labels[0]).toBe("10 Dec 2025");
    expect(labels[2]).toBe("10 Dec 2026");
    expect(labels[1]).toMatch(/ 2026$/);
  });

  it("leaves the year off inside one calendar year", () => {
    const card = trendOf(from(Date.UTC(2026, 0, 1), 30));
    expect(card.querySelector('svg[role="img"]')!.getAttribute("aria-label")).toMatch(
      /^Daily adherence from 1 Jan to 30 Jan: /,
    );
    expect([...axis(card)].map(textOf).join(" ")).not.toMatch(/20\d\d/);
  });
});

describe("the Over time jump link", () => {
  const key = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
  // A year of days, pooled by week. Only the listed days expected a dose.
  const year = (expecting: number[]) =>
    Array.from({ length: 365 }, (_, i) => seriesDay(key(i), expecting.includes(i) ? 1 : 0, 0));
  const overTime = (dailyAdherence: unknown) => {
    const { doc } = page({ dailyAdherence, detail: fullDetail });
    return {
      link: navLinks(doc).some(([label]) => label === "Over time"),
      section: headings(doc).includes("Adherence over time"),
    };
  };

  it("is not offered when two scheduled days fall in one week and the chart has one point", () => {
    expect(overTime(year([3, 4]))).toEqual({ link: false, section: false });
  });

  it("is offered once two weeks are measured", () => {
    expect(overTime(year([3, 10]))).toEqual({ link: true, section: true });
  });
});

describe("the adherence trend over a long range", () => {
  const key = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
  const longSeries = Array.from({ length: 365 }, (_, i) =>
    seriesDay(key(i), 1, i < 7 ? 0 : 1, { doseCount: 1 }),
  );
  const trendOf = (dailyAdherence: unknown) =>
    cardOf(page({ dailyAdherence, detail: fullDetail }).doc, "Adherence over time");

  it("draws weeks, and says so in the caption and the chart's name", () => {
    const card = trendOf(longSeries);
    expect(textOf(card)).toContain("Each week's scheduled doses taken");
    expect(textOf(card)).not.toContain("Each day's");
    const label = card.querySelector('svg[role="img"]')!.getAttribute("aria-label")!;
    expect(label).toMatch(/^Weekly adherence from /);
    expect(label).toContain("lowest 0%, highest 100%, over 53 weeks with a dose due.");
    // 53 weekly points, not 365 daily ones: one "L" per point after the first.
    const line = card.querySelector('path[fill="none"]')!.getAttribute("d")!;
    expect(line.match(/L/g)).toHaveLength(52);
  });

  it("stays daily for a short range", () => {
    const card = trendOf(longSeries.slice(0, 30));
    expect(textOf(card)).toContain("Each day's scheduled doses taken");
    expect(card.querySelector('svg[role="img"]')!.getAttribute("aria-label")).toMatch(
      /^Daily adherence from .* over 30 days with a dose due\.$/,
    );
  });
});

describe("the analytics page for an as-needed-only account", () => {
  const { doc } = page({
    avgAdherence: 0,
    dailyAdherence: base.dailyAdherence.map((d) =>
      seriesDay(d.date, 0, 0, { doseCount: d.doseCount }),
    ),
    detail: { ...fullDetail, adherenceApplies: false, timing: null },
  });

  it("shows a dash for average adherence, never 0%", () => {
    const label = [...doc.querySelectorAll("span")].find((s) => textOf(s) === "Avg Adherence")!;
    const card = label.closest("div.rounded-xl")!;
    expect(textOf(card.querySelector("p")!)).toBe("—");
    expect(textOf(card)).toContain("No doses expected in the days counted");
    expect(textOf(card)).not.toContain("0%");
  });

  it("drops the adherence-over-time and timing sections and their links", () => {
    expect(headings(doc)).not.toContain("Adherence over time");
    expect(headings(doc)).not.toContain("Timing against schedule");
    const labels = navLinks(doc).map(([label]) => label);
    expect(labels).not.toContain("Over time");
    expect(labels).not.toContain("Timing");
    expect(labels).toContain("As needed");
  });

  it("points from the empty adherence card to as-needed use", () => {
    const card = cardOf(doc, "Per-Medication Adherence (30 days)");
    expect(card.querySelector('a[href="#as-needed"]')).not.toBeNull();
    expect(textOf(card)).not.toContain("No data yet");
  });
});

describe("the analytics page for a new account", () => {
  const { doc } = page({
    medications: [],
    avgAdherence: 0,
    totalDoses: 0,
    streak: 0,
    detail: emptyDetail,
  });

  it("offers the way to add a medication and none of the detail sections", () => {
    const action = [...doc.querySelectorAll("a")].find((a) => textOf(a) === "Add a medication");
    expect(action?.getAttribute("href")).toBe("/medications/new");
    expect(headings(doc)).toEqual([
      "Activity (last 30 days)",
      "Per-Medication Adherence (30 days)",
      "Day of Week Distribution",
      "Time of Day Distribution",
    ]);
  });

  it("links only to the sections that are there", () => {
    expect(navLinks(doc).map(([label]) => label)).toEqual(["Activity", "Adherence", "Patterns"]);
  });
});

describe("the side-effects card", () => {
  const sideEffects = {
    frequency: [{ name: "Nausea", count: 3, severities: { mild: 2, severe: 1 } }],
    byMedication: [],
  };
  const withSeverity = (severe: number) =>
    page({
      sideEffects,
      detail: {
        ...fullDetail,
        bucketDays: 1,
        sideEffects: {
          takenDoses: 12,
          dosesWithEffects: 2,
          bySeverity: { mild: 2, moderate: 0, severe },
          buckets: [
            { start: "2026-10-01", total: 2, severe: 0 },
            { start: "2026-10-02", total: 0, severe: 0 },
            { start: "2026-10-03", total: 1, severe },
          ],
        },
      },
    });

  it("says how many doses carried one and draws a bar per day", () => {
    const card = cardOf(withSeverity(0).doc, "Side Effects");
    expect(textOf(card).replace(/\s+/g, " ")).toContain("2 of 12 doses had a side effect logged.");
    const bars = [...card.querySelectorAll("[role='img']")];
    expect(bars.map((b) => b.getAttribute("aria-label"))).toEqual([
      "1 Oct: 2 side effects",
      "2 Oct: 0 side effects",
      "3 Oct: 1 side effect",
    ]);
    expect(bars.map((b) => b.getAttribute("style"))).toEqual([
      "height: 100%",
      "height: 0%",
      "height: 50%",
    ]);
  });

  it("shows the year on the bars and the axis only when they run across two", () => {
    // The 1y preset: weekly buckets from last December to this one read
    // "11 Dec" at both ends of the axis.
    const across = page({
      sideEffects,
      detail: {
        ...fullDetail,
        bucketDays: 7,
        sideEffects: {
          takenDoses: 12,
          dosesWithEffects: 2,
          bySeverity: { mild: 2, moderate: 0, severe: 0 },
          buckets: [
            { start: "2025-12-11", total: 1, severe: 0 },
            { start: "2026-12-10", total: 1, severe: 0 },
          ],
        },
      },
    });
    const card = cardOf(across.doc, "Side Effects");
    const bars = [...card.querySelectorAll("[role='img']")];
    expect(bars.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Week of 11 Dec 2025: 1 side effect",
      "Week of 10 Dec 2026: 1 side effect",
    ]);
    expect(bars.map((b) => b.getAttribute("title"))).toEqual(["11 Dec 2025: 1", "10 Dec 2026: 1"]);
    const axis = [...card.querySelectorAll("[aria-hidden='true'] > span")].map(textOf);
    expect(axis).toEqual(["11 Dec 2025", "10 Dec 2026"]);

    const within = cardOf(withSeverity(0).doc, "Side Effects");
    expect([...within.querySelectorAll("[aria-hidden='true'] > span")].map(textOf)).toEqual([
      "1 Oct",
      "3 Oct",
    ]);
  });

  it("colours Severe only when there is one", () => {
    const wrong = toneClass("wrong", "text");
    const severeOf = (doc: Document) =>
      [...cardOf(doc, "Side Effects").querySelectorAll("span")].find((s) =>
        textOf(s).startsWith("Severe"),
      )!;
    expect([...severeOf(withSeverity(1).doc).classList]).toContain(wrong);
    expect(textOf(severeOf(withSeverity(1).doc))).toBe("Severe 1");
    expect([...severeOf(withSeverity(0).doc).classList]).not.toContain(wrong);
    expect(withSeverity(0).html.match(STATUS_TOKEN) ?? []).toEqual([]);
  });
});

describe("today, which is not finished", () => {
  const today = seriesDay("2026-10-16", 0, 0, { doseCount: 1, finished: false });
  const sparkOf = (dailyAdherence: unknown) =>
    page({ dailyAdherence, detail: fullDetail }).doc.querySelector(
      'svg[aria-label="Daily adherence over period"]',
    );

  it("is left off the headline adherence sparkline", () => {
    const finished = [seriesDay("2026-10-14", 3, 1), seriesDay("2026-10-15", 3, 3)];
    // With today on the end the line fell back to 0 for a day nobody has
    // missed; it is the same line as the two finished days alone.
    expect(sparkOf([...finished, today])!.innerHTML).toBe(sparkOf(finished)!.innerHTML);
    // One finished day is not a line.
    expect(sparkOf([finished[0], today])).toBeNull();
  });

  it("leaves a day that expected nothing off that sparkline too", () => {
    // A weekdays-only medication over a weekend: plotted, the two days that
    // expected nothing drew a fall to 0% and back.
    const weekdays = [seriesDay("2026-10-15", 1, 1), seriesDay("2026-10-16", 1, 1)];
    const weekend = [seriesDay("2026-10-17", 0, 0), seriesDay("2026-10-18", 0, 0)];
    const monday = seriesDay("2026-10-19", 1, 1);
    expect(sparkOf([...weekdays, ...weekend, monday])!.innerHTML).toBe(
      sparkOf([...weekdays, monday])!.innerHTML,
    );
    // One scored day among days expecting nothing is not a line.
    expect(sparkOf([weekdays[0], ...weekend])).toBeNull();
  });

  it("says under the trend that today is left out", () => {
    const days = [seriesDay("2026-10-14", 3, 1), seriesDay("2026-10-15", 3, 3), today];
    const card = cardOf(
      page({ dailyAdherence: days, detail: fullDetail }).doc,
      "Adherence over time",
    );
    expect(textOf(card)).toContain("today is left out until it is over");
  });
});
