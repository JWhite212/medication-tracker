<script lang="ts">
  import GlassCard from "$components/ui/GlassCard.svelte";
  import { WEEKDAY_SHORT, gridLevel, plural } from "$lib/utils/analytics-format";

  // Taken doses by [weekday][hour], in the user's timezone.
  let { id, grid }: { id: string; grid: number[][] } = $props();

  const LEVELS = [
    "var(--color-heatmap-0)",
    "var(--color-heatmap-1)",
    "var(--color-heatmap-2)",
    "var(--color-heatmap-3)",
    "var(--color-heatmap-4)",
  ];
  const HOURS = Array.from({ length: 24 }, (_, h) => h);
  const hh = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

  const busiest = $derived.by(() => {
    let best = { dow: 0, hour: 0, count: 0 };
    grid.forEach((row, dow) =>
      row.forEach((count, hour) => {
        if (count > best.count) best = { dow, hour, count };
      }),
    );
    return best;
  });
  const total = $derived(grid.reduce((n, row) => n + row.reduce((a, b) => a + b, 0), 0));
  const summary = $derived(
    `${plural(total, "dose")} by weekday and hour. Busiest: ${WEEKDAY_SHORT[busiest.dow]} at ${hh(
      busiest.hour,
    )}, ${plural(busiest.count, "dose")}.`,
  );
</script>

{#if total > 0}
  <GlassCard>
    <h2 {id} class="mb-1 scroll-mt-6 text-lg font-semibold">Week at a glance</h2>
    <p class="text-text-muted mb-4 text-xs">
      When doses were taken, by weekday and hour. Busiest: {WEEKDAY_SHORT[busiest.dow]} at {hh(
        busiest.hour,
      )}.
    </p>
    <div class="overflow-x-auto">
      <div role="img" aria-label={summary} class="w-max">
        {#each grid as row, dow (dow)}
          <div class="flex items-center gap-px pb-px">
            <span class="text-text-muted w-8 shrink-0 text-[10px]">{WEEKDAY_SHORT[dow]}</span>
            {#each row as count, hour (hour)}
              <div
                class="h-4 w-[11px] rounded-xs sm:w-4"
                style="background: {LEVELS[gridLevel(count, busiest.count)]}"
                title="{WEEKDAY_SHORT[dow]} {hh(hour)}: {count}"
              ></div>
            {/each}
          </div>
        {/each}
        <div class="flex gap-px pt-1" aria-hidden="true">
          <span class="w-8 shrink-0"></span>
          {#each HOURS as hour (hour)}
            <span class="text-text-muted w-[11px] text-[10px] sm:w-4">
              {hour % 6 === 0 ? hour : ""}
            </span>
          {/each}
        </div>
      </div>
    </div>
  </GlassCard>
{/if}
