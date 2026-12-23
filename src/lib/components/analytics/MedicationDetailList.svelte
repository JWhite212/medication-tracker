<script lang="ts">
  import GlassCard from "$components/ui/GlassCard.svelte";
  import Sparkline from "$components/Sparkline.svelte";
  import { FOCUS_RING } from "$components/ui/Button.svelte";
  import { offsetPhrase, plural, unscoredNote } from "$lib/utils/analytics-format";
  import { toneClass } from "$lib/utils/status-tone";
  import {
    formatDuration,
    formatUserDate,
    formatUserTime,
    isoDayKey,
    type DateFormat,
    type TimeFormat,
  } from "$lib/utils/time";

  type Detail = {
    medicationId: string;
    medicationName: string;
    colour: string;
    isArchived: boolean;
    kind: "scheduled" | "as-needed";
    takenEvents: number;
    takenQuantity: number;
    skippedEvents: number;
    /** The taken doses `adherence` is scored on. Absent: `takenEvents`. */
    scoredTakenEvents?: number;
    expectedTotal: number | null;
    missedEvents: number | null;
    adherence: number | null;
    activeDays: number;
    lastTakenAt: Date | null;
    longestIntervalMs: number | null;
    medianIntervalMs: number | null;
    timing: { sampleSize: number; medianOffsetMinutes: number } | null;
    sideEffectCount: number;
    spark: number[];
  };

  let {
    id,
    medications,
    bucketDays,
    timezone,
    todayKey,
    dateFormat,
    timeFormat,
  }: {
    id: string;
    medications: Detail[];
    bucketDays: number;
    timezone: string;
    /** The account's civil day right now (`detail.todayKey`). */
    todayKey: string;
    dateFormat: DateFormat;
    timeFormat: TimeFormat;
  } = $props();

  const CHIP = `rounded-full px-2 py-0.5 text-xs ${toneClass("neutral", "chip")}`;

  // "3 Jan" is this year's unless it says otherwise. Both years are read in
  // the account's zone: late on 31 Dec UTC is already next year in Auckland.
  const inAnotherYear = (at: Date) => isoDayKey(at, timezone).slice(0, 4) !== todayKey.slice(0, 4);

  // Only what was measured. An as-needed medication has no adherence, no
  // expectation and no missed count, so it gets no such rows at all.
  function factsFor(m: Detail): { label: string; value: string; note?: string }[] {
    const facts: { label: string; value: string; note?: string }[] = [
      {
        label: "Doses taken",
        value: String(m.takenEvents),
        note: m.takenQuantity !== m.takenEvents ? `${m.takenQuantity} units in all` : undefined,
      },
    ];
    if (m.adherence !== null && m.expectedTotal !== null) {
      const scored = m.scoredTakenEvents ?? m.takenEvents;
      facts.push({
        label: "Adherence",
        value: `${m.adherence}%`,
        // The pair the percentage is scored on: doses before today over what
        // those days expected. It printed every dose taken, today's
        // included, so "85.7% · 7 taken · 7 scheduled" sat beside "Missed 1".
        // Two counts side by side, not "8 of 7": extra doses are not a
        // subset of what was scheduled.
        note: `${scored} taken · ${m.expectedTotal} scheduled${unscoredNote(m.takenEvents - scored)}`,
      });
    }
    if (m.missedEvents !== null) facts.push({ label: "Missed", value: String(m.missedEvents) });
    facts.push({ label: "Skipped", value: String(m.skippedEvents) });
    facts.push({ label: "Days with a dose", value: String(m.activeDays) });
    if (m.lastTakenAt) {
      facts.push({
        label: "Last taken",
        value: formatUserDate(m.lastTakenAt, timezone, dateFormat, {
          year: inAnotherYear(m.lastTakenAt),
        }),
        note: formatUserTime(m.lastTakenAt, timezone, timeFormat),
      });
    }
    if (m.medianIntervalMs !== null && m.longestIntervalMs !== null) {
      facts.push({
        label: "Typical gap",
        value: formatDuration(m.medianIntervalMs),
        note: `Longest ${formatDuration(m.longestIntervalMs)}`,
      });
    }
    if (m.timing) {
      facts.push({
        label: "Timing",
        value: offsetPhrase(m.timing.medianOffsetMinutes),
        note: `Median over ${plural(m.timing.sampleSize, "dose")}`,
      });
    }
    facts.push({ label: "Side effects", value: String(m.sideEffectCount) });
    return facts;
  }
</script>

{#if medications.length > 0}
  <GlassCard>
    <h2 {id} class="mb-1 scroll-mt-6 text-lg font-semibold">Medication detail</h2>
    <p class="text-text-muted mb-4 text-xs">
      Open a medication for its own numbers in this period.
    </p>
    <div class="space-y-2">
      {#each medications as m (m.medicationId)}
        <details class="border-glass-border group rounded-lg border">
          <summary
            class="flex min-h-11 cursor-pointer list-none items-center gap-x-3 rounded-lg px-3 py-2 {FOCUS_RING}"
          >
            <span
              class="h-2.5 w-2.5 shrink-0 rounded-full"
              style="background-color: {m.colour}"
              aria-hidden="true"
            ></span>
            <!-- The name and its chips wrap inside their own box, so the figures
                 and the chevron hold the same place on every row. The box never
                 goes under 5rem, the width of a chip: a chip cannot shrink, and
                 at 320px it ran over the figures. Below that the figures give
                 way and wrap instead. -->
            <span class="flex min-w-20 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
              <span class="text-sm font-medium wrap-anywhere">{m.medicationName}</span>
              {#if m.kind === "as-needed"}<span class={CHIP}>As needed</span>{/if}
              {#if m.isArchived}<span class={CHIP}>Archived</span>{/if}
            </span>
            <span class="text-text-secondary text-right text-sm tabular-nums">
              {m.adherence !== null ? `${m.adherence}% · ` : ""}{plural(m.takenEvents, "dose")}
            </span>
            <span
              class="text-text-muted shrink-0 text-xs transition-transform group-open:rotate-180"
              aria-hidden="true"
            >
              ▾
            </span>
          </summary>
          <div class="border-glass-border border-t px-3 py-4">
            <dl class="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3">
              {#each factsFor(m) as fact (fact.label)}
                <div>
                  <dt class="text-text-secondary text-xs">{fact.label}</dt>
                  <dd class="text-text-primary mt-0.5 text-base font-semibold">{fact.value}</dd>
                  {#if fact.note}<dd class="text-text-muted text-xs">{fact.note}</dd>{/if}
                </div>
              {/each}
            </dl>
            {#if m.spark.length > 1 && m.takenEvents > 0}
              <p class="text-text-muted mt-4 mb-1 text-xs">
                Doses per {bucketDays === 7 ? "week" : "day"}
              </p>
              <div class={toneClass("neutral", "text")}>
                <Sparkline
                  values={m.spark}
                  height={32}
                  ariaLabel="{m.medicationName}: doses per {bucketDays === 7 ? 'week' : 'day'}"
                />
              </div>
            {/if}
          </div>
        </details>
      {/each}
    </div>
  </GlassCard>
{/if}
