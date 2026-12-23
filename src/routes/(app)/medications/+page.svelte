<script lang="ts">
  import { tick } from "svelte";
  import type { SubmitFunction } from "@sveltejs/kit";
  import { enhance } from "$app/forms";
  import { actionErrorMessage } from "$lib/utils/form-errors";
  import type { TimeFormat } from "$lib/utils/time";
  import { beginDoseWrite } from "$components/dose-writes/begin-dose-write";
  import { getDoseWriteLock } from "$components/dose-writes/dose-write-lock.svelte";
  import MedicationCard from "$lib/components/MedicationCard.svelte";
  import Button from "$lib/components/ui/Button.svelte";
  import EmptyState from "$components/EmptyState.svelte";
  import StockPauseNotice from "$components/StockPauseNotice.svelte";
  import { summariseStockPause } from "$lib/utils/stock-pause";
  import emptyMedications from "$lib/assets/397d3a76-85b0-43ee-a0c2-981053e4040c.webp";

  let { data } = $props();

  // The (app) layout's dose-write lock. A move re-sorts the keyed cards, so it
  // takes the same lock as a card's Log: a Log tap cannot land on a card that
  // has just slid under the finger, and a move cannot start while a log is
  // still in flight. Reorder is not a dose write, so it keeps `update()`, but
  // it starts through the same gate (`beginDoseWrite`) as every one: offline,
  // or while a write is in flight, the move is refused and says why.
  const lock = getDoseWriteLock();

  const timeFormat = $derived(data.preferences.timeFormat as TimeFormat);
  const timeSinceDaysFromHours = $derived(data.preferences.timeSinceDaysFromHours);

  // Every active medication, as-needed ones included: this page is where a
  // medication is managed, and "Pause all" pauses each one listed here.
  const stockPause = $derived(summariseStockPause(data.medications));

  let announcement = $state("");

  /**
   * Reordering succeeded silently: the list re-rendered with no announcement,
   * and when an item reached either end its own button became `disabled`, which
   * makes the browser drop focus to <body> — so a keyboard user lost both the
   * result and their place, mid-task.
   */
  function reorder(
    medication: { id: string; name: string },
    direction: "up" | "down",
  ): SubmitFunction {
    return ({ cancel }) => {
      // Refused: the gate has already cancelled the move and told the user.
      if (!beginDoseWrite(cancel, lock)) return;
      return async ({ result, update }) => {
        try {
          await update();
          // An expired session (the action's own error(401)) and a throw out of
          // swapSortOrder both land here. Announcing a position then would state a
          // move that did not happen — and on an error result `update()` has
          // already swapped the page for the error boundary, so the focus grab
          // would reach into a destroyed DOM. Report it through the live region
          // rather than returning silently, which CLAUDE.md calls out as its own
          // failure mode.
          if (result.type !== "success") {
            announcement = actionErrorMessage(result, "Could not reorder medications.");
            return;
          }
          const index = data.medications.findIndex((m: { id: string }) => m.id === medication.id);
          announcement = `${medication.name} moved to position ${index + 1} of ${data.medications.length}`;
          await tick();
          const same = document.getElementById(`move-${medication.id}-${direction}`);
          const opposite = document.getElementById(
            `move-${medication.id}-${direction === "up" ? "down" : "up"}`,
          );
          // Prefer the button just pressed; fall back to its sibling when the move
          // disabled it.
          const target = same && !(same as HTMLButtonElement).disabled ? same : opposite;
          target?.focus();
        } finally {
          // After the reload and the focus hand-off, so the cards are in their
          // new places before a Log tap is allowed again.
          lock.release();
        }
      };
    };
  }
</script>

<svelte:head>
  <title>Medications — MedTracker</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-center justify-between">
    <!-- tabindex="-1": the last-resort focus target (`pageHeading`, parked
         without scrolling) when the card focus was on is gone: after an Undo,
         or a Log refused for a medication deleted elsewhere. -->
    <h1 tabindex="-1" class="text-2xl font-bold">Medications</h1>
    <Button variant="primary" size="sm" href="/medications/new">+ Add Medication</Button>
  </div>

  {#if data.medications.length === 0}
    <EmptyState
      illustration={emptyMedications}
      illustrationAlt="No medications yet — add your first medication to start tracking doses"
      title="No medications yet"
      body="Add a medication to start tracking doses, set reminders, and view adherence."
      action={{ href: "/medications/new", label: "+ Add your first medication" }}
    />
  {:else}
    <p class="sr-only" role="status">{announcement}</p>
    <StockPauseNotice summary={stockPause} />
    <div class="space-y-3">
      {#each data.medications as medication, i (medication.id)}
        <div class="flex items-center gap-2">
          <!-- 32x44 each. They were about 20px square and 2px apart, under
               the 24px minimum (WCAG 2.5.8) with overlapping spacing circles.
               Stacked rather than side by side, so the pair costs one 32px
               column of a 320px screen instead of two; at 92px the stack is
               still shorter than the shortest card beside it. The glyph keeps
               its size; only the hit area grows. -->
          <div class="flex flex-col gap-1">
            <form method="POST" action="?/reorder" use:enhance={reorder(medication, "up")}>
              <input type="hidden" name="medicationId" value={medication.id} />
              <input type="hidden" name="direction" value="up" />
              <button
                type="submit"
                id="move-{medication.id}-up"
                disabled={i === 0}
                aria-label="Move {medication.name} up"
                class="text-text-muted hover:bg-surface-overlay hover:text-text-primary flex h-11 w-8 items-center justify-center rounded-md text-xs disabled:pointer-events-none disabled:opacity-30"
              >
                <span aria-hidden="true">&#9650;</span>
              </button>
            </form>
            <form method="POST" action="?/reorder" use:enhance={reorder(medication, "down")}>
              <input type="hidden" name="medicationId" value={medication.id} />
              <input type="hidden" name="direction" value="down" />
              <button
                type="submit"
                id="move-{medication.id}-down"
                disabled={i === data.medications.length - 1}
                aria-label="Move {medication.name} down"
                class="text-text-muted hover:bg-surface-overlay hover:text-text-primary flex h-11 w-8 items-center justify-center rounded-md text-xs disabled:pointer-events-none disabled:opacity-30"
              >
                <span aria-hidden="true">&#9660;</span>
              </button>
            </form>
          </div>
          <!-- min-w-0 keeps the card shrinkable. Without it this flex item's
               automatic minimum is the card's min-content width, so anything
               unbreakable in the card (it was a long medication name) widened
               it past a 320px screen and pushed the Log button off the edge. -->
          <div class="min-w-0 flex-1">
            <MedicationCard
              {medication}
              timezone={data.user.timezone}
              {timeFormat}
              {timeSinceDaysFromHours}
            />
          </div>
        </div>
      {/each}
    </div>
  {/if}

  {#if data.archived.length > 0}
    <details class="border-glass-border bg-glass rounded-xl border backdrop-blur-xl">
      <summary
        class="text-text-secondary hover:text-text-primary cursor-pointer px-5 py-4 text-sm font-medium"
      >
        Archived ({data.archived.length})
      </summary>
      <div class="space-y-2 px-5 pb-5">
        {#each data.archived as med (med.id)}
          <a
            href="/medications/{med.id}"
            class="border-glass-border hover:bg-surface-overlay flex items-center gap-3 rounded-lg border px-4 py-3 transition-colors"
          >
            <div class="h-3 w-3 rounded-full" style="background-color: {med.colour}"></div>
            <span class="text-sm">{med.name}</span>
            <span class="text-text-muted ml-auto text-xs">View &rarr;</span>
          </a>
        {/each}
      </div>
    </details>
  {/if}
</div>
