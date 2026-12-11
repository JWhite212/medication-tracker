<script lang="ts">
  import GlassCard from "$components/ui/GlassCard.svelte";
  import {
    bucketTrend,
    buildTrendChartShape,
    measuredTrendValues,
    trendIsDrawn,
    trendSpansYears,
  } from "$lib/utils/trend-chart";
  import { dayKeyLabel, plural } from "$lib/utils/analytics-format";
  import type { DateFormat } from "$lib/utils/time";

  let {
    id,
    series,
    dateFormat,
  }: {
    id: string;
    /** `getDailyAdherenceSeries`: one point per civil day, oldest first. */
    series: { date: string; credited: number; expectedExact: number }[];
    dateFormat: DateFormat;
  } = $props();

  const W = 300;
  const H = 120;

  // A day that expected nothing has no adherence. It is a gap in the line,
  // not a 0%: the series scores it 0 only because it has to return a number.
  // Past `DAILY_TREND_LIMIT` days the points are weeks, which `bucketTrend` owns.
  const plan = $derived(bucketTrend(series));
  const weekly = $derived(plan.size === 7);
  const values = $derived(plan.points.map((p) => p.value));
  const measured = $derived(measuredTrendValues(plan));
  // The page's jump link reads the same `trendIsDrawn`, so it cannot drift.
  const drawn = $derived(trendIsDrawn(plan));
  const shape = $derived(buildTrendChartShape(values, W, H));

  const first = $derived(plan.points[0]?.from);
  const last = $derived(plan.points[plan.points.length - 1]?.to);
  const middle = $derived(plan.points[Math.floor((plan.points.length - 1) / 2)]?.from);

  // The year only when the labels would otherwise be ambiguous: a range that
  // crosses a new year, where "10 Dec" names two different days.
  const label = (key: string) => dayKeyLabel(key, dateFormat, { year: trendSpansYears(plan) });

  const summary = $derived(
    measured.length === 0
      ? ""
      : `${weekly ? "Weekly" : "Daily"} adherence from ${label(first)} to ${label(last)}: ` +
          `lowest ${Math.min(...measured)}%, highest ${Math.max(...measured)}%, ` +
          `over ${plural(measured.length, weekly ? "week" : "day")} with a dose due.`,
  );
</script>

{#if drawn}
  <GlassCard>
    <h2 {id} class="mb-1 scroll-mt-6 text-lg font-semibold">Adherence over time</h2>
    <p class="text-text-muted mb-4 text-xs">
      {#if weekly}
        Each week's scheduled doses taken, in weeks counted from the first day shown. The line
        breaks on weeks with no dose due. Today is left out until it is over.
      {:else}
        Each day's scheduled doses taken. A medication taken every few days counts on the day a dose
        falls due. The line breaks on days with no dose due, and today is left out until it is over.
      {/if}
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
          <span>{label(first)}</span>
          {#if plan.points.length > 2}<span>{label(middle)}</span>{/if}
          <span>{label(last)}</span>
        </div>
      </div>
    </div>
  </GlassCard>
{/if}
