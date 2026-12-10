<script lang="ts">
  import GlassCard from "$components/ui/GlassCard.svelte";
  import { buildTrendChartShape } from "$lib/utils/trend-chart";
  import { dayKeyLabel, plural } from "$lib/utils/analytics-format";
  import type { DateFormat } from "$lib/utils/time";

  let {
    id,
    series,
    dateFormat,
  }: {
    id: string;
    /** `getDailyAdherenceSeries`: one point per civil day, oldest first. */
    series: { date: string; expected: number; adherence: number }[];
    dateFormat: DateFormat;
  } = $props();

  const W = 300;
  const H = 120;

  // A day that expected nothing has no adherence. It is a gap in the line,
  // not a 0%: the series scores it 0 only because it has to return a number.
  const values = $derived(series.map((d) => (d.expected > 0 ? d.adherence : null)));
  const measured = $derived(values.filter((v): v is number => v !== null));
  const shape = $derived(buildTrendChartShape(values, W, H));

  const first = $derived(series[0]?.date);
  const last = $derived(series[series.length - 1]?.date);
  const middle = $derived(series[Math.floor((series.length - 1) / 2)]?.date);

  const summary = $derived(
    measured.length === 0
      ? ""
      : `Daily adherence from ${dayKeyLabel(first, dateFormat)} to ${dayKeyLabel(last, dateFormat)}: ` +
          `lowest ${Math.min(...measured)}%, highest ${Math.max(...measured)}%, ` +
          `over ${plural(measured.length, "day")} with a scheduled dose.`,
  );
</script>

{#if measured.length > 1}
  <GlassCard>
    <h2 {id} class="mb-1 scroll-mt-6 text-lg font-semibold">Adherence over time</h2>
    <p class="text-text-muted mb-4 text-xs">
      Each day's scheduled doses taken. The line breaks on days with nothing scheduled.
    </p>
    <div class="flex gap-2">
      <div
        class="text-text-muted flex h-36 flex-col justify-between text-right text-[10px] leading-none"
        aria-hidden="true"
      >
        <span>100%</span><span>50%</span><span>0%</span>
      </div>
      <div class="min-w-0 flex-1">
        <svg
          role="img"
          aria-label={summary}
          viewBox="0 0 {W} {H}"
          preserveAspectRatio="none"
          class="text-accent-ink block h-36 w-full"
        >
          {#each [1, H / 2, H - 1] as y (y)}
            <line
              x1="0"
              x2={W}
              y1={y}
              y2={y}
              stroke="var(--color-border-strong)"
              stroke-width="1"
              stroke-dasharray="2 4"
              vector-effect="non-scaling-stroke"
            />
          {/each}
          {#each shape.areas as area, i (i)}
            <path d={area} fill="currentColor" fill-opacity="0.12" stroke="none" />
          {/each}
          {#each shape.lines as line, i (i)}
            <path
              d={line}
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linejoin="round"
              stroke-linecap="round"
              vector-effect="non-scaling-stroke"
            />
          {/each}
          <!-- A zero-length round-capped stroke: a dot that stays round while
               the viewBox is stretched, which a <circle> would not. -->
          {#each shape.dots as dot, i (i)}
            <path
              d="M {dot.x} {dot.y} l 0.01 0"
              stroke="currentColor"
              stroke-width="5"
              stroke-linecap="round"
              vector-effect="non-scaling-stroke"
            />
          {/each}
        </svg>
        <div class="text-text-muted mt-1 flex justify-between text-[10px]" aria-hidden="true">
          <span>{dayKeyLabel(first, dateFormat)}</span>
          {#if series.length > 2}<span>{dayKeyLabel(middle, dateFormat)}</span>{/if}
          <span>{dayKeyLabel(last, dateFormat)}</span>
        </div>
      </div>
    </div>
  </GlassCard>
{/if}
