<script lang="ts">
  import GlassCard from "$components/ui/GlassCard.svelte";
  import Button from "$components/ui/Button.svelte";
  import { signed } from "$lib/utils/analytics-format";
  import {
    formatUserDate,
    isoDayKey,
    formatUserTime,
    type DateFormat,
    type TimeFormat,
  } from "$lib/utils/time";

  type Item = {
    id: string;
    at: Date;
    kind: "taken" | "skipped" | "missed" | "refill" | "adjustment" | "started" | "archived";
    medicationName: string;
    colour: string;
    quantity: number | null;
  };

  let {
    id,
    activity,
    timezone,
    dateFormat,
    timeFormat,
  }: {
    id: string;
    activity: Item[];
    timezone: string;
    dateFormat: DateFormat;
    timeFormat: TimeFormat;
  } = $props();

  // A custom range can cover several years, and without the year two events
  // a year apart print the same date. It is shown only then: within one year
  // it is noise on every row.
  const showYear = $derived(
    new Set(activity.map((item) => isoDayKey(item.at, timezone).slice(0, 4))).size > 1,
  );

  // The verb carries what happened; nothing here is coloured by outcome.
  function describe(item: Item): { verb: string; detail: string } {
    switch (item.kind) {
      case "taken":
        return {
          verb: "Took",
          detail: item.quantity !== null && item.quantity > 1 ? ` ×${item.quantity}` : "",
        };
      case "skipped":
        return { verb: "Skipped", detail: "" };
      case "missed":
        return { verb: "Marked missed:", detail: "" };
      case "refill":
        return { verb: "Refilled", detail: ` (${signed(item.quantity ?? 0)})` };
      case "adjustment":
        return { verb: "Adjusted stock of", detail: ` (${signed(item.quantity ?? 0)})` };
      case "started":
        return { verb: "Started", detail: "" };
      case "archived":
        return { verb: "Archived", detail: "" };
    }
  }
</script>

{#if activity.length > 0}
  <GlassCard>
    <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
      <h2 {id} class="scroll-mt-6 text-lg font-semibold">Recent activity</h2>
      <Button variant="ghost" size="sm" href="/log">Dose history</Button>
    </div>
    <ol class="space-y-3" role="list">
      {#each activity as item (item.id)}
        {@const said = describe(item)}
        <li class="flex items-start gap-3 text-sm">
          <span
            class="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
            style="background-color: {item.colour}"
            aria-hidden="true"
          ></span>
          <span class="text-text-primary min-w-0 flex-1">
            {said.verb} <span class="font-medium">{item.medicationName}</span>{said.detail}
          </span>
          <time
            datetime={item.at.toISOString()}
            class="text-text-muted shrink-0 text-right text-xs tabular-nums"
          >
            {formatUserDate(item.at, timezone, dateFormat, { year: showYear })},
            {formatUserTime(item.at, timezone, timeFormat)}
          </time>
        </li>
      {/each}
    </ol>
  </GlassCard>
{/if}
