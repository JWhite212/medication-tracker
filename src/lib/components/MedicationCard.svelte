<script lang="ts">
  import { onMount } from "svelte";
  import { enhance } from "$app/forms";
  import type { MedicationWithStats } from "$lib/types";
  import { formatDosage } from "$lib/utils/dosage";
  import { getMedicationBackground } from "$lib/utils/medication-style";
  import { expectedWeeklyDoses, adherencePercent } from "$lib/utils/adherence";
  import { formatDoseLabel } from "$lib/utils/dashboard-copy";
  import { formatUserTime, type TimeFormat } from "$lib/utils/time";
  import { toneClass } from "$lib/utils/status-tone";
  import { createDoseWrite } from "$components/dose-writes/dose-write.svelte";
  import { refillChip } from "$components/RefillsCard.svelte";
  import Button from "$components/ui/Button.svelte";
  import { createStockPauseForm } from "$components/stock-pause/stock-pause-form.svelte";
  import { isOutOfStock, isPausedForStock } from "$lib/utils/stock-pause";
  import TimeSince from "$components/TimeSince.svelte";
  import Sparkline from "$components/Sparkline.svelte";

  let {
    medication,
    timezone,
    timeFormat,
    timeSinceDaysFromHours,
  }: {
    medication: MedicationWithStats;
    /** The user's profile zone and clock: the toast says when the dose was logged. */
    timezone: string;
    timeFormat: TimeFormat;
    /** The account's hours-before-days switch for "Last taken". */
    timeSinceDaysFromHours: number;
  } = $props();

  const isScheduled = $derived(medication.scheduleType === "scheduled");
  const weeklyExpected = $derived(
    expectedWeeklyDoses(medication.expectedDailyDoses, medication.scheduleIntervalHours),
  );
  const adherence = $derived(
    isScheduled ? adherencePercent(medication.weeklyDoseCount, weeklyExpected) : 0,
  );

  // The status chips, decided here rather than inline so the header can tell
  // whether it has any. On a narrow card the chip group wraps onto a row of
  // its own under the name, and an empty group would still take that row and
  // open a gap there, so it is only rendered when it holds something.
  //
  // Explicit === false, not !medication.notificationsEnabled: a row that
  // reaches this component without the field (an older cached payload, or a
  // narrowed projection added later) would be undefined, and the falsy form
  // would render "Muted" on every medication. This fails safe instead.
  const muted = $derived(medication.notificationsEnabled === false);
  // One chip, decided by RefillsCard's one rule: amber "Reorder soon" when the
  // forecast tier or the user's own alert threshold says so, neutral days left
  // for the watch tier, nothing otherwise.
  const chip = $derived(
    refillChip({
      severity: medication.refillSeverity ?? "ok",
      daysUntilRefill: medication.daysUntilRefill,
      inventoryCount: medication.inventoryCount,
      inventoryAlertThreshold: medication.inventoryAlertThreshold,
    }),
  );

  // "Pause until restocked" is offered only while tracked stock is 0, so the
  // toggle and its chip are absent from every other card.
  const outOfStock = $derived(isOutOfStock(medication));
  const paused = $derived(isPausedForStock(medication));
  const pauseForm = createStockPauseForm(() => medication.name);

  let logButton = $state<HTMLButtonElement>();

  // `type="button"` until hydrated. Before then use:enhance is not attached,
  // and a native post would log a dose with no Undo and navigate the user to
  // the dashboard. A tap before hydration does nothing, as it always has.
  let mounted = $state(false);
  onMount(() => {
    mounted = true;
  });

  /**
   * Quick-log from the Medications list, through the same write path as every
   * dashboard dose control: the layout's write lock (a second tap, or a tap
   * during a reorder, is refused), the offline gate, a reload that waits out
   * a lost connection before anything can be retried, and an Undo that
   * deletes the dose it logged.
   *
   * It used to `fetch` the dashboard's action and ignore the `doseId` it
   * returned, so there was nothing to undo, and a network failure said only
   * "try again", which is exactly how a dose gets logged twice.
   *
   * No `focusAfter`: focus is moved only if the reload lost it, and then to
   * whatever held it at the tap, which for a keyboard user is this button,
   * else, when the reload removed this card (a 404 for a medication deleted
   * elsewhere), the page's h1, parked without scrolling.
   */
  const write = createDoseWrite(() => {
    const label = formatDoseLabel(medication.name, medication.dosageAmount, medication.dosageUnit);
    const tz = timezone;
    const tf = timeFormat;
    return {
      undo: { kind: "delete", focusTarget: () => logButton ?? null },
      // Called after the reload, with the time the response arrived: the time
      // it states is when the log landed, in the user's own zone, never when
      // a slow reload happened to finish.
      buildToast: (_doseId, respondedAt) =>
        `${label} logged at ${formatUserTime(respondedAt, tz, tf)}`,
    };
  });
</script>

<!-- The quick-log button is a flex sibling of the link rather than laid over
     it. Absolutely positioned in the top-right corner it sat on the status
     chips, and because it was hidden until hover it was an invisible target
     on a touch screen. In the flow it takes its own column and the link
     narrows to make room, so the two cannot overlap at any width.

     The link still answers a click anywhere on the card, not only on its
     own narrower box: its ::after is stretched over this wrapper, which is
     why the wrapper is `relative`. The button is positioned and above it in
     z-order, so it keeps its own clicks. Without the overlay the strip
     beside and below the button lit up on hover and then did nothing. -->
<div
  class="border-glass-border bg-glass hover:bg-glass-hover relative flex rounded-xl border backdrop-blur-xl transition-colors"
>
  <a
    href="/medications/{medication.id}"
    class="block min-w-0 flex-1 p-4 pr-3 after:absolute after:inset-0 after:rounded-xl"
  >
    <!-- The chips share the name's row while there is room and wrap beneath
         it when there is not: the swatch and name claim 12rem before the
         chips are allowed alongside, which at 320px they never are. -->
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div class="flex min-w-0 grow basis-48 items-center gap-4">
        <div
          class="h-10 w-10 shrink-0 rounded-lg"
          style="background: {getMedicationBackground(
            medication.colour,
            medication.colourSecondary,
            medication.pattern,
          )}"
        ></div>
        <!-- A long word in the name, form or category has to break inside
             this column rather than widen the card past a 320px screen.
             wrap-anywhere does the breaking and, unlike wrap-break-word, also
             lowers the column's min-content width, which is what a flex
             item's automatic minimum is sized by; break-word could not, and
             left the card overflowing at 320px while the page's wrapper
             lacked min-w-0. Every flex item from that wrapper down to here
             carries min-w-0 as well, so the card is sized by the row it sits
             in rather than by its content. -->
        <div class="min-w-0 flex-1 wrap-anywhere">
          <p class="font-medium">{medication.name}</p>
          <p class="text-text-secondary text-sm">
            {formatDosage(medication.dosageAmount, medication.dosageUnit)} &middot; {medication.form}
            <span class="bg-glass ml-2 rounded-full px-2 py-0.5 text-xs">
              {medication.category}
            </span>
          </p>
        </div>
      </div>
      {#if muted || chip || paused}
        <div class="flex flex-wrap items-center gap-2">
          {#if paused}
            <span
              data-paused-chip
              class="bg-glass text-text-secondary rounded-full px-2 py-1 text-xs font-medium"
              title="No doses show as due and no dose reminders are sent until you restock"
            >
              Paused
            </span>
          {/if}
          {#if muted}
            <span
              class="bg-glass text-text-secondary rounded-full px-2 py-1 text-xs font-medium"
              title="Notifications are off for this medication"
            >
              Muted
            </span>
          {/if}
          {#if chip}
            <!-- The space after the glyph is an expression because Svelte drops a
                 literal one at an {#if} edge. -->
            <!-- eslint-disable svelte/no-useless-mustaches -->
            <span
              data-stock-chip
              class="rounded-md px-2 py-1 text-xs font-semibold {toneClass(chip.tone, 'chip')}"
            >
              {#if chip.glyph}<span aria-hidden="true">{chip.glyph}</span>{" "}{/if}{chip.text}
            </span>
            <!-- eslint-enable svelte/no-useless-mustaches -->
          {/if}
        </div>
      {/if}
    </div>

    <!-- Stats row -->
    <div class="text-text-secondary mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      {#if medication.lastTakenAt}
        <span>
          Last taken: <TimeSince
            date={medication.lastTakenAt}
            daysFromHours={timeSinceDaysFromHours}
          />
        </span>
      {:else}
        <span>Never taken</span>
      {/if}

      {#if medication.daysUntilRefill !== null}
        <span>~{medication.daysUntilRefill}d supply left</span>
      {/if}
    </div>

    <!-- Adherence mini-bar (scheduled meds only) -->
    {#if isScheduled}
      <div class="mt-2 flex items-center gap-2">
        <div class="bg-glass h-1.5 flex-1 overflow-hidden rounded-full">
          <div
            class="h-full rounded-full transition-all"
            style="width: {adherence}%; background: {medication.colour}"
          ></div>
        </div>
        <span class="text-text-muted shrink-0 text-xs tabular-nums">{adherence}%</span>
      </div>
    {/if}

    {#if medication.sparkline && medication.sparkline.length > 1}
      <div class="text-text-muted mt-2 flex items-center gap-2">
        <span class="text-[10px] tracking-wider uppercase">14d</span>
        <div class="flex-1" style="color: {medication.colour}">
          <Sparkline
            values={medication.sparkline}
            color="currentColor"
            height={20}
            ariaLabel="14-day dose count for {medication.name}"
          />
        </div>
      </div>
    {/if}
  </a>

  <!-- Quick log button. Visible text rather than a bare "+", which read as
       "add a medication"; the name leads with that same word so a voice
       command of "click Log" matches it (WCAG 2.5.3). At least 44px each way
       because it is the one control on the card a thumb is aimed at, and
       unconditionally rather than behind a pointer query: `pointer: coarse`
       describes only the primary pointer, so a touchscreen laptop would get
       the small size.
       Its border-strong edge measures 3.12:1 on the dark card and 3.43:1 on
       the light one, but 2.98:1 while the dark card is hovered. That is
       accepted rather than fixed here: the visible "Log" text is what
       identifies the control, so WCAG 1.4.11 does not require its edge to
       reach 3:1, and raising border-strong is a palette-wide change. -->
  <!-- The right-hand column: Log, and under it the pause toggle while the
       medication is out of stock. `items-end` keeps both against the card's
       edge, so the wider toggle does not push Log off its place. -->
  <div class="relative z-10 mt-4 mr-4 mb-4 flex shrink-0 flex-col items-end gap-2 self-start">
    <form method="POST" action="/dashboard?/logDose" use:enhance={write.submit}>
      <input type="hidden" name="medicationId" value={medication.id} />
      <input type="hidden" name="quantity" value="1" />
      <!-- aria-disabled, never `disabled`: a disabled button cannot keep focus,
         so pressing it from the keyboard dropped focus to <body>. "false"
         rather than no attribute at rest, which the targets tests read. -->
      <button
        bind:this={logButton}
        type={mounted ? "submit" : "button"}
        class="border-border-strong text-accent-ink hover:bg-accent hover:text-accent-fg relative z-10 inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border px-3 text-sm font-medium transition-colors aria-disabled:cursor-not-allowed"
        aria-label="Log a dose of {medication.name}"
        aria-disabled={write.busy ? "true" : "false"}
        onkeydown={write.onkeydown}
      >
        <!-- The label only hides while the log is in flight, so the button keeps
           its width and the name column beside it does not reflow. -->
        <span class={write.pending ? "invisible" : ""}>Log</span>
        {#if write.pending}
          <span
            class="absolute inset-0 m-auto h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent"
            aria-hidden="true"
          ></span>
        {/if}
      </button>
    </form>
    {#if outOfStock}
      <!-- md, not sm: 44px, like Log above it. No pending words, only the
           spinner: the label and the pending label share one cell, and
           "Pausing…" made this column 145px of a 320px card. -->
      <form
        method="POST"
        action={paused ? "/medications?/resume" : "/medications?/pause"}
        use:enhance={pauseForm.submit}
      >
        <input type="hidden" name="medicationId" value={medication.id} />
        <Button
          type="submit"
          pending={pauseForm.pending}
          pendingLabel=""
          aria-label={paused
            ? `Resume ${medication.name}`
            : `Pause ${medication.name} until restocked`}
        >
          {paused ? "Resume" : "Pause"}
        </Button>
      </form>
    {/if}
  </div>
</div>
