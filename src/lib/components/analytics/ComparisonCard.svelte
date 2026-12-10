<script lang="ts">
  import GlassCard from "$components/ui/GlassCard.svelte";
  import { changeLabel, plural } from "$lib/utils/analytics-format";

  type Row = {
    key: string;
    label: string;
    unit: "count" | "percent";
    current: number | null;
    previous: number | null;
  };

  let {
    id,
    rows,
    hasPrevious,
    currentLabel,
    window,
  }: {
    id: string;
    rows: Row[];
    hasPrevious: boolean;
    currentLabel: string;
    /** `detail.comparisonWindow`: what the two periods are, which differs. */
    window: { kind: "preset" | "custom"; days: number };
  } = $props();

  // A preset's two periods are NOT the same length: this one runs to now, so
  // it holds today's part-day on top of its full days. Only a custom range is
  // compared with an equal number of days.
  const explanation = $derived(
    window.kind === "preset"
      ? `This period is the last ${plural(window.days, "full day")} plus today so far. ` +
          `The previous period is the ${plural(window.days, "full day")} before it.`
      : `The previous period is the ${plural(window.days, "day")} before this range.`,
  );

  const show = (row: Row, value: number | null) =>
    value === null ? "—" : row.unit === "percent" ? `${value}%` : String(value);
</script>

<!-- Numbers side by side, and no colour: a change is reported, not judged. -->
<GlassCard>
  <h2 {id} class="mb-1 scroll-mt-6 text-lg font-semibold">Compared with the previous period</h2>
  <p class="text-text-muted mb-4 text-xs">
    {#if hasPrevious}
      {explanation}
    {:else}
      Nothing was logged in the previous period, so there is nothing to compare yet.
    {/if}
  </p>
  <div class="overflow-x-auto">
    <table class="w-full text-sm">
      <thead>
        <tr class="text-text-muted text-left text-xs">
          <th scope="col" class="pb-2 font-medium">Measure</th>
          <th scope="col" class="pb-2 pl-3 text-right font-medium">{currentLabel}</th>
          <th scope="col" class="pb-2 pl-3 text-right font-medium">Previous</th>
          <th scope="col" class="pb-2 pl-3 text-right font-medium">Change</th>
        </tr>
      </thead>
      <tbody>
        {#each rows as row (row.key)}
          <tr class="border-glass-border border-t">
            <th scope="row" class="text-text-primary py-2 pr-3 text-left font-normal"
              >{row.label}</th
            >
            <td class="text-text-primary py-2 pl-3 text-right font-semibold tabular-nums">
              {show(row, row.current)}
            </td>
            <td class="text-text-secondary py-2 pl-3 text-right tabular-nums">
              {show(row, row.previous)}
            </td>
            <td class="text-text-secondary py-2 pl-3 text-right tabular-nums">
              {changeLabel(row) ?? "—"}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
</GlassCard>
