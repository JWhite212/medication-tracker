<script lang="ts">
  import GlassCard from "$components/ui/GlassCard.svelte";
  import Sparkline from "$components/Sparkline.svelte";
  import { plural } from "$lib/utils/analytics-format";
  import { toneClass } from "$lib/utils/status-tone";

  type Usage = {
    medicationId: string;
    medicationName: string;
    colour: string;
    takenEvents: number;
    takenQuantity: number;
    activeDays: number;
    perWeek: number | null;
    previousTaken: number;
    spark: number[];
  };

  let {
    id,
    usage,
    bucketDays,
    hasPrevious,
  }: { id: string; usage: Usage[]; bucketDays: number; hasPrevious: boolean } = $props();
</script>

<!-- Use is counted and never scored: an as-needed medication expects nothing,
     so there is no adherence here and no "too many" or "too few". -->
{#if usage.length > 0}
  <GlassCard>
    <h2 {id} class="mb-1 scroll-mt-6 text-lg font-semibold">As-needed use</h2>
    <p class="text-text-muted mb-4 text-xs">
      How often as-needed medications were taken. They have no schedule, so no adherence.
    </p>
    <ul class="space-y-5" role="list">
      {#each usage as m (m.medicationId)}
        <li>
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span
              class="h-2.5 w-2.5 shrink-0 rounded-full"
              style="background-color: {m.colour}"
              aria-hidden="true"
            ></span>
            <span class="font-medium">{m.medicationName}</span>
            <span class="text-text-secondary ml-auto tabular-nums">
              {plural(m.takenEvents, "dose")} on {plural(m.activeDays, "day")}
            </span>
          </div>
          <p class="text-text-muted mt-1 text-xs">
            {#if m.perWeek !== null}About {m.perWeek} a week.{/if}
            {#if m.takenQuantity !== m.takenEvents}{m.takenQuantity} units in all.{/if}
            {#if hasPrevious}Previous period: {plural(m.previousTaken, "dose")}.{/if}
          </p>
          {#if m.spark.length > 1}
            <div class="{toneClass('neutral', 'text')} mt-2">
              <Sparkline
                values={m.spark}
                height={28}
                ariaLabel="{m.medicationName}: doses per {bucketDays === 7 ? 'week' : 'day'}"
              />
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </GlassCard>
{/if}
