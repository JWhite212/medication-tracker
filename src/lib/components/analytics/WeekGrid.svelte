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
  // Every non-empty cell, for the table under the picture. The grid's cells
  // carry their count only in `title`, which a keyboard cannot reach.
  const cells = $derived(
    grid.flatMap((row, dow) =>
      row.flatMap((count, hour) => (count > 0 ? [{ dow, hour, count }] : [])),
    ),
  );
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
      <div role="img" aria-label={summary} class="w-full sm:w-max">
        {#each grid as row, dow (dow)}
          <div class="flex items-center gap-px pb-px">
            <span class="text-text-muted w-7 shrink-0 text-[10px]">{WEEKDAY_SHORT[dow]}</span>
            {#each row as count, hour (hour)}
              <div
                class="h-4 min-w-0 flex-1 rounded-xs sm:w-4 sm:flex-none"
                style="background: {LEVELS[gridLevel(count, busiest.count)]}"
                title="{WEEKDAY_SHORT[dow]} {hh(hour)}: {count}"
              ></div>
            {/each}
          </div>
        {/each}
        <div class="flex gap-px pt-1" aria-hidden="true">
          <span class="w-7 shrink-0"></span>
          {#each HOURS as hour (hour)}
            <span
              class="text-text-muted min-w-0 flex-1 text-[10px] whitespace-nowrap sm:w-4 sm:flex-none"
            >
              {hour % 6 === 0 ? hour : ""}
            </span>
          {/each}
        </div>
      </div>
    </div>
    <!-- py-3.5 round a 16px line makes the summary a 44px target. -->
    <details class="mt-1 text-sm">
      <summary class="text-text-secondary cursor-pointer py-3.5 text-xs">
        Show the counts as a table
      </summary>
      <table class="w-full max-w-xs text-xs">
        <thead>
          <tr class="text-text-muted text-left">
            <th scope="col" class="pb-1 font-medium">Day</th>
            <th scope="col" class="pb-1 font-medium">Hour</th>
            <th scope="col" class="pb-1 text-right font-medium">Doses</th>
          </tr>
        </thead>
        <tbody>
          {#each cells as cell (`${cell.dow}-${cell.hour}`)}
            <tr class="border-glass-border border-t">
              <td class="py-1">{WEEKDAY_SHORT[cell.dow]}</td>
              <td class="py-1 tabular-nums">{hh(cell.hour)}</td>
              <td class="py-1 text-right tabular-nums">{cell.count}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </details>
  </GlassCard>
{/if}
