<script lang="ts">
  import { toneClass } from "$lib/utils/status-tone";
  import { NOTHING_EXPECTED, plural, unscoredNote } from "$lib/utils/analytics-format";

  // The percentage is scored on finished days only (`getPerMedicationStats`:
  // `scoredTakenEvents` over `expectedTotal`), so the fraction under it is
  // that same pair. It used to print the factual `doseCount`, which includes
  // today's doses: "0% · 1 / 6 doses", and "0% · 2 / 0 doses" on a range of
  // just today. Doses not scored yet are named beside it instead of inside it. They are
  // nearly always today's, but a dose may be timed up to five minutes ahead,
  // which near midnight is tomorrow: the wording says when they count, not
  // which day they are on.

  let {
    stats,
    trends = [],
  }: {
    stats: {
      medicationId: string;
      medicationName: string;
      colour: string;
      adherence: number;
      doseCount: number;
      expectedTotal: number;
      /** Doses inside the days `expectedTotal` charges. Absent: `doseCount`. */
      scoredTakenEvents?: number;
    }[];
    trends?: {
      medicationId: string;
      trend: { direction: "up" | "down" | "flat"; percent: number };
    }[];
  } = $props();

  function getTrend(medicationId: string) {
    return trends.find((t) => t.medicationId === medicationId)?.trend;
  }
</script>

<div class="space-y-3">
  {#each stats as stat}
    {@const trend = getTrend(stat.medicationId)}
    {@const scored = stat.scoredTakenEvents ?? stat.doseCount}
    {@const unscored = stat.doseCount - scored}
    {@const measured = stat.expectedTotal > 0}
    <div class="space-y-1">
      <div class="flex items-center justify-between text-sm">
        <div class="flex items-center gap-2">
          <div class="h-2.5 w-2.5 rounded-full" style="background-color: {stat.colour}"></div>
          <span class="font-medium">{stat.medicationName}</span>
        </div>
        <div class="flex items-center gap-1.5">
          <span class="text-text-secondary">{measured ? `${stat.adherence}%` : "\u2014"}</span>
          {#if measured && trend && trend.direction !== "flat"}
            <span class="text-xs {toneClass('neutral', 'text')}">
              {trend.direction === "up" ? "\u2191" : "\u2193"}{trend.percent}%
            </span>
          {/if}
        </div>
      </div>
      <div class="bg-glass h-2 overflow-hidden rounded-full">
        <div
          class="h-full rounded-full transition-all duration-500"
          style="width: {measured
            ? Math.min(stat.adherence, 100)
            : 0}%; background-color: {stat.colour}"
        ></div>
      </div>
      <p class="text-text-muted text-xs">
        {#if measured}
          {scored} / {stat.expectedTotal} doses{unscoredNote(unscored)}
        {:else}
          <!-- Not "nothing scheduled yet": this is also a medication that
               stopped before the period, for which nothing ever will be. -->
          {NOTHING_EXPECTED}{stat.doseCount > 0 ? ` · ${plural(stat.doseCount, "dose")} taken` : ""}
        {/if}
      </p>
    </div>
  {/each}
</div>
