<script lang="ts">
  import GlassCard from "$components/ui/GlassCard.svelte";
  import { offsetPhrase, plural } from "$lib/utils/analytics-format";

  type Timing = {
    sampleSize: number;
    medianOffsetMinutes: number;
    onTimeCount: number;
    buckets: { key: string; label: string; count: number }[];
  } | null;

  let { id, timing }: { id: string; timing: Timing } = $props();

  const max = $derived(Math.max(...(timing?.buckets.map((b) => b.count) ?? [0]), 1));
  const share = (count: number) =>
    timing && timing.sampleSize > 0 ? Math.round((count / timing.sampleSize) * 100) : 0;
</script>

{#if timing}
  <GlassCard>
    <h2 {id} class="mb-1 scroll-mt-6 text-lg font-semibold">Timing against schedule</h2>
    <p class="text-text-muted mb-4 text-xs">
      {plural(timing.sampleSize, "dose")} of medications with a set time, compared with the times they
      are scheduled for now. Interval and as-needed medications have no set time to compare.
    </p>
    <dl class="mb-5 grid grid-cols-2 gap-4">
      <div>
        <dt class="text-text-secondary text-xs">Typical dose</dt>
        <dd class="text-text-primary mt-1 text-xl font-bold">
          {offsetPhrase(timing.medianOffsetMinutes)}
        </dd>
        <dd class="text-text-muted mt-0.5 text-xs">Median against the scheduled time</dd>
      </div>
      <div>
        <dt class="text-text-secondary text-xs">Within 15 minutes</dt>
        <dd class="text-text-primary mt-1 text-xl font-bold">{share(timing.onTimeCount)}%</dd>
        <dd class="text-text-muted mt-0.5 text-xs">
          {timing.onTimeCount} of {timing.sampleSize}
        </dd>
      </div>
    </dl>
    <ul class="space-y-2" role="list">
      {#each timing.buckets as bucket (bucket.key)}
        <li class="flex items-center gap-3">
          <span class="w-28 shrink-0 text-sm">{bucket.label}</span>
          <div
            class="bg-surface-overlay h-4 flex-1 overflow-hidden rounded-full"
            aria-hidden="true"
          >
            <div
              class="bg-accent/70 h-full rounded-full"
              style="width: {(bucket.count / max) * 100}%"
            ></div>
          </div>
          <span class="text-text-muted w-16 shrink-0 text-right text-xs tabular-nums">
            {bucket.count} · {share(bucket.count)}%
          </span>
        </li>
      {/each}
    </ul>
  </GlassCard>
{/if}
