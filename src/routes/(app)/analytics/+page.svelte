<script lang="ts">
  import GlassCard from "$components/ui/GlassCard.svelte";
  import Heatmap from "$components/Heatmap.svelte";
  import AdherenceChart from "$components/AdherenceChart.svelte";
  import Sparkline from "$components/Sparkline.svelte";
  import InsightsCard from "$components/InsightsCard.svelte";
  import StatusBreakdownBar from "$components/StatusBreakdownBar.svelte";
  import MedicalDisclaimer from "$lib/components/MedicalDisclaimer.svelte";
  import MedicationFilterSelect from "$lib/components/MedicationFilterSelect.svelte";
  import Toggle from "$components/ui/Toggle.svelte";
  import EmptyState from "$components/EmptyState.svelte";
  import SectionNav from "$components/analytics/SectionNav.svelte";
  import ComparisonCard from "$components/analytics/ComparisonCard.svelte";
  import TrendChart from "$components/analytics/TrendChart.svelte";
  import ConsistencyCard from "$components/analytics/ConsistencyCard.svelte";
  import WeekGrid from "$components/analytics/WeekGrid.svelte";
  import TimingCard from "$components/analytics/TimingCard.svelte";
  import MedicationDetailList from "$components/analytics/MedicationDetailList.svelte";
  import AsNeededCard from "$components/analytics/AsNeededCard.svelte";
  import StockCard from "$components/analytics/StockCard.svelte";
  import ActivityTimeline from "$components/analytics/ActivityTimeline.svelte";
  import { goto } from "$app/navigation";
  import { toneClass, toneOf } from "$lib/utils/status-tone";
  import { SEVERITY } from "$lib/utils/side-effect-severity";
  import { dayKeyLabel, plural } from "$lib/utils/analytics-format";
  import { formatUserDate, type DateFormat, type TimeFormat } from "$lib/utils/time";

  let { data } = $props();

  // Analytics reports numbers and does not judge them: the trend arrows and
  // sparklines below share this one neutral ink, and the side-effect bars and
  // chips take the neutral tone. The day-of-week and time-of-day charts keep
  // the accent; chart colour is outside the status-colour spec.
  const NEUTRAL_TEXT = toneClass("neutral", "text");

  const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const WEEKEND_DOW = new Set([0, 6]);

  const maxDayCount = $derived(
    Math.max(...data.dayOfWeek.map((d: { count: number }) => d.count), 1),
  );
  const maxHourCount = $derived(Math.max(...data.hourly.map((h: { count: number }) => h.count), 1));
  const PERIODS = [
    { value: 7, label: "7d" },
    { value: 30, label: "30d" },
    { value: 90, label: "90d" },
    { value: 365, label: "1y" },
  ] as const;

  function periodLabel(days: number): string {
    return days === 365 ? "1 year" : `${days} days`;
  }

  // A custom From/To window replaces the preset period for everything the
  // queries measure, so it replaces it here too: the labels name the range,
  // the heatmap spans it, and no preset Toggle claims to be selected. `range`
  // is null (or absent, on a payload from before it existed) under a preset.
  const range = $derived(data.range ?? null);

  // `fromKey`/`toKey` are civil-date KEYS; formatting their UTC midnight in
  // "UTC" renders that same date, through the user's date-format preference.
  function keyLabel(key: string): string {
    const [y, m, d] = key.split("-").map(Number);
    return formatUserDate(
      new Date(Date.UTC(y, m - 1, d)),
      "UTC",
      data.preferences.dateFormat as DateFormat,
    );
  }

  const windowLabel = $derived(
    range ? `${keyLabel(range.fromKey)} – ${keyLabel(range.toKey)}` : periodLabel(data.period),
  );

  // keepFocus/noScroll for the same reason setMedFilter below has them: without
  // them every range change drops focus to the top of the document and scrolls
  // there, so a keyboard user loses their place on each press. These two were
  // the outliers.
  function setPeriod(value: number) {
    const url = new URL(window.location.href);
    url.searchParams.set("period", String(value));
    url.searchParams.delete("from");
    url.searchParams.delete("to");
    goto(url.toString(), { invalidateAll: true, keepFocus: true, noScroll: true });
  }

  function setDateRange(key: string, value: string) {
    const url = new URL(window.location.href);
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
    goto(url.toString(), { invalidateAll: true, keepFocus: true, noScroll: true });
  }

  const detail = $derived(data.detail);
  const dateFormat = $derived(data.preferences.dateFormat as DateFormat);
  const timeFormat = $derived(data.preferences.timeFormat as TimeFormat);
  // With no medication at all there is nothing for the detail sections to
  // describe, and a table of zeros would only bury the prompt to add one.
  const hasMedications = $derived(data.medications.length > 0);

  const severities = $derived(
    (["mild", "moderate", "severe"] as const).map((key) => ({
      key,
      word: SEVERITY[key].word,
      count: detail.sideEffects.bySeverity[key],
      // Severe is the one grade that reads as something gone wrong, and only
      // when there is one: a "Severe 0" stays in the neutral ink.
      ink:
        detail.sideEffects.bySeverity[key] > 0
          ? toneClass(toneOf(SEVERITY[key].status), "text")
          : NEUTRAL_TEXT,
    })),
  );
  const effectBuckets = $derived(detail.sideEffects.buckets);
  const maxEffectBucket = $derived(Math.max(...effectBuckets.map((b) => b.total), 1));

  // The jump links, in page order. Each entry's condition is the same one its
  // section renders on, so no link points at a section that is not there.
  const sections = $derived(
    [
      { id: "activity", label: "Activity", show: true },
      { id: "adherence", label: "Adherence", show: true },
      { id: "compare", label: "Compare", show: hasMedications },
      {
        id: "trend",
        label: "Over time",
        show: hasMedications && data.dailyAdherence.filter((d) => d.expected > 0).length > 1,
      },
      {
        id: "consistency",
        label: "Consistency",
        show: hasMedications && detail.runs.totalDays > 0,
      },
      { id: "patterns", label: "Patterns", show: true },
      { id: "timing", label: "Timing", show: hasMedications && detail.timing !== null },
      { id: "medications", label: "Medications", show: detail.medications.length > 0 },
      { id: "as-needed", label: "As needed", show: detail.asNeeded.length > 0 },
      { id: "side-effects", label: "Side effects", show: data.sideEffects.frequency.length > 0 },
      { id: "stock", label: "Stock", show: detail.stock.length > 0 },
      { id: "recent", label: "Recent", show: detail.activity.length > 0 },
    ].filter((section) => section.show),
  );

  function setMedFilter(ids: string[]) {
    const url = new URL(window.location.href);
    url.searchParams.delete("med");
    for (const id of ids) url.searchParams.append("med", id);
    // keepFocus/noScroll so toggling checkboxes in the popover doesn't
    // jump the page while data reloads.
    goto(url.toString(), { invalidateAll: true, keepFocus: true, noScroll: true });
  }
</script>

<svelte:head>
  <title>Analytics — MedTracker</title>
</svelte:head>

<div class="mx-auto max-w-3xl space-y-6">
  <MedicalDisclaimer variant="inline" />

  <InsightsCard insights={data.insights} />

  <div class="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
    <h1 tabindex="-1" class="text-2xl font-bold">Analytics</h1>
    <MedicationFilterSelect
      medications={data.medications}
      selectedIds={data.selectedMedIds}
      onchange={setMedFilter}
    />
    <div class="border-glass-border bg-glass flex gap-1 rounded-lg border p-1 backdrop-blur-xl">
      {#each PERIODS as p (p.value)}
        <!-- aria-pressed comes from Toggle, which states the selection beyond its colour. -->
        <Toggle
          pressed={range === null && data.period === p.value}
          onclick={() => setPeriod(p.value)}
        >
          {p.label}
        </Toggle>
      {/each}
    </div>
    <div class="flex items-center gap-2">
      <!-- Named to match the equivalent pair on /log, which already labels them. -->
      <input
        type="date"
        aria-label="From date"
        value={data.from}
        onchange={(e) => setDateRange("from", e.currentTarget.value)}
        class="border-border-strong bg-surface-raised text-text-primary rounded-lg border px-3 py-1.5 text-sm"
      />
      <span class="text-text-muted text-xs">to</span>
      <input
        type="date"
        aria-label="To date"
        value={data.to}
        onchange={(e) => setDateRange("to", e.currentTarget.value)}
        class="border-border-strong bg-surface-raised text-text-primary rounded-lg border px-3 py-1.5 text-sm"
      />
    </div>
  </div>

  <SectionNav {sections} />

  {#if !hasMedications}
    <EmptyState
      title="Nothing to analyse yet"
      body="Add a medication and log a dose. This page fills in as your history builds up."
      action={{ href: "/medications/new", label: "Add a medication" }}
    />
  {/if}

  <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:gap-4">
    <GlassCard class="animate-fade-in-up text-center" style="animation-delay: 0ms">
      <p class="text-text-primary text-3xl font-bold">{data.streak}</p>
      <p class="text-text-secondary mt-1 text-sm">Day Streak</p>
    </GlassCard>
    <GlassCard class="animate-fade-in-up text-center" style="animation-delay: 80ms">
      <!-- A dash, not 0%, when nothing was scheduled: an as-needed-only
           account has no adherence to average. -->
      <p class="text-text-primary text-3xl font-bold">
        {detail.adherenceApplies ? `${data.avgAdherence}%` : "—"}
      </p>
      <div class="mt-1 flex items-center justify-center gap-1.5">
        <span class="text-text-secondary text-sm">Avg Adherence</span>
        {#if detail.adherenceApplies && data.trends.adherence.direction !== "flat"}
          <span class="text-xs {NEUTRAL_TEXT}">
            {data.trends.adherence.direction === "up" ? "\u2191" : "\u2193"}{data.trends.adherence
              .percent}%
          </span>
        {/if}
      </div>
      {#if !detail.adherenceApplies}
        <p class="text-text-muted mt-2 text-xs">No scheduled doses in this period</p>
      {:else if data.dailyAdherence.length > 1}
        <div class="{NEUTRAL_TEXT} mt-2">
          <Sparkline
            values={data.dailyAdherence.map((d) => d.adherence)}
            color="currentColor"
            height={28}
            ariaLabel="Daily adherence over period"
          />
        </div>
      {/if}
    </GlassCard>
    <GlassCard class="animate-fade-in-up text-center" style="animation-delay: 160ms">
      <p class="text-text-primary text-3xl font-bold">
        {data.totalDoses}
      </p>
      <div class="mt-1 flex items-center justify-center gap-1.5">
        <span class="text-text-secondary text-sm">Doses ({windowLabel})</span>
        {#if data.trends.doses.direction !== "flat"}
          <span class="text-xs {NEUTRAL_TEXT}">
            {data.trends.doses.direction === "up" ? "\u2191" : "\u2193"}{data.trends.doses.percent}%
          </span>
        {/if}
      </div>
      {#if data.dailyAdherence.length > 1}
        <div class="{NEUTRAL_TEXT} mt-2">
          <Sparkline
            values={data.dailyAdherence.map((d) => d.doseCount)}
            color="currentColor"
            height={28}
            ariaLabel="Daily doses over period"
          />
        </div>
      {/if}
    </GlassCard>
  </div>

  <GlassCard>
    <h2 id="activity" class="mb-4 scroll-mt-6 text-lg font-semibold">
      Activity ({range ? windowLabel : `last ${windowLabel}`})
    </h2>
    <Heatmap
      data={data.dailyCounts}
      days={range ? range.days : data.period}
      endKey={range?.toKey}
      timezone={data.user.timezone}
      {dateFormat}
    />
  </GlassCard>

  <GlassCard>
    <h2 id="adherence" class="mb-4 scroll-mt-6 text-lg font-semibold">
      Per-Medication Adherence ({windowLabel})
    </h2>
    {#if data.medStats.length > 0}
      <AdherenceChart stats={data.medStats} trends={data.trends.perMedication} />
    {:else if detail.asNeeded.length > 0}
      <p class="text-text-secondary">
        Only as-needed medications here, and they have no schedule to measure against. Their use is
        under <a href="#as-needed" class="text-accent-ink underline">As-needed use</a>.
      </p>
    {:else}
      <p class="text-text-secondary">No data yet</p>
    {/if}
  </GlassCard>

  <StatusBreakdownBar
    takenEvents={data.statusBreakdown.takenEvents}
    skippedEvents={data.statusBreakdown.skippedEvents}
    missedEvents={data.statusBreakdown.missedEvents}
    expectedTotal={data.statusBreakdown.expectedTotal}
  />

  {#if hasMedications}
    <ComparisonCard
      id="compare"
      rows={detail.comparison}
      hasPrevious={detail.hasPrevious}
      currentLabel={range ? "This range" : `Last ${windowLabel}`}
    />

    <TrendChart id="trend" series={data.dailyAdherence} {dateFormat} />

    <ConsistencyCard
      id="consistency"
      streak={data.streak}
      runs={detail.runs}
      weekdayAdherence={detail.weekdayAdherence}
      skipsByWeekday={detail.skipsByWeekday}
      {dateFormat}
    />
  {/if}

  <GlassCard>
    <h2 id="patterns" class="mb-4 scroll-mt-6 text-lg font-semibold">Day of Week Distribution</h2>
    <div class="overflow-x-auto">
      <div class="flex h-32 gap-2" style="min-width: 20rem">
        {#each Array.from({ length: 7 }, (_, i) => i) as dow}
          {@const count =
            data.dayOfWeek.find((d: { dayOfWeek: number }) => d.dayOfWeek === dow)?.count ?? 0}
          <div class="flex h-full flex-1 flex-col items-center justify-end gap-1">
            <div
              role="img"
              aria-label="{DAY_LABELS[dow]}: {count} dose{count === 1 ? '' : 's'}"
              class="w-full rounded-t transition-all {WEEKEND_DOW.has(dow)
                ? 'bg-accent/40'
                : 'bg-accent/70'}"
              style="height: {(count / maxDayCount) * 100}%"
              title="{DAY_LABELS[dow]}: {count}"
            ></div>
            <span class="text-text-muted text-[10px]">{DAY_LABELS[dow]}</span>
          </div>
        {/each}
      </div>
    </div>
  </GlassCard>

  <GlassCard>
    <h2 class="mb-2 text-lg font-semibold">Time of Day Distribution</h2>
    {#if data.scheduledHours.length > 0}
      <p class="text-text-muted mb-3 text-xs">
        Triangles mark scheduled times{data.scheduleVariance
          ? `. Avg ${data.scheduleVariance.avgMinutesOff} min off-schedule (fixed-time meds, n=${data.scheduleVariance.sampleSize})`
          : ""}
      </p>
    {/if}
    <div class="overflow-x-auto">
      <div class="flex h-36 gap-1" style="min-width: 28rem">
        {#each Array.from({ length: 24 }, (_, i) => i) as hour}
          {@const count = data.hourly.find((h: { hour: number }) => h.hour === hour)?.count ?? 0}
          {@const scheduled = data.scheduledHours.includes(hour)}
          <div class="flex h-full flex-1 flex-col items-center justify-end gap-1">
            <!-- Decorative duplicate: the bar's own label already ends in
                 ", scheduled time". Unhidden this announced as "black
                 down-pointing triangle" once per scheduled hour. -->
            <div
              class="text-accent-ink flex h-3 items-end text-[10px] leading-none"
              aria-hidden="true"
            >
              {scheduled ? "▼" : ""}
            </div>
            <div
              role="img"
              aria-label="{hour.toString().padStart(2, '0')}:00, {count} dose{count === 1
                ? ''
                : 's'}{scheduled ? ', scheduled time' : ''}"
              class="bg-accent/70 w-full rounded-t transition-all"
              style="height: {(count / maxHourCount) * 100}%"
              title="{hour.toString().padStart(2, '0')}:00 — {count}{scheduled
                ? ' (scheduled)'
                : ''}"
            ></div>
            {#if hour % 6 === 0}
              <span class="text-text-muted text-[10px]">{hour}</span>
            {/if}
          </div>
        {/each}
      </div>
    </div>
  </GlassCard>

  <WeekGrid id="week" grid={detail.weekGrid} />

  {#if hasMedications}
    <TimingCard id="timing" timing={detail.timing} />
  {/if}

  <MedicationDetailList
    id="medications"
    medications={detail.medications}
    bucketDays={detail.bucketDays}
    timezone={data.user.timezone}
    {dateFormat}
    {timeFormat}
  />

  <AsNeededCard
    id="as-needed"
    usage={detail.asNeeded}
    bucketDays={detail.bucketDays}
    hasPrevious={detail.hasPrevious}
  />

  {#if data.sideEffects.frequency.length > 0}
    <GlassCard>
      <h2 id="side-effects" class="mb-1 scroll-mt-6 text-lg font-semibold">Side Effects</h2>
      <p class="text-text-muted mb-4 text-xs">
        {detail.sideEffects.dosesWithEffects} of {plural(detail.sideEffects.takenDoses, "dose")} had a
        side effect logged.
        {#each severities as severity (severity.key)}
          <span class="ml-2 whitespace-nowrap {severity.ink}">{severity.word} {severity.count}</span
          >
        {/each}
      </p>
      <div class="space-y-2">
        {#each data.sideEffects.frequency as effect}
          {@const maxCount = data.sideEffects.frequency[0].count}
          <div class="flex items-center gap-3">
            <span class="w-28 truncate text-sm">{effect.name}</span>
            <div class="bg-surface-overlay h-4 flex-1 overflow-hidden rounded-full">
              <div
                class="h-full rounded-full {toneClass('neutral', 'bar')}"
                style="width: {(effect.count / maxCount) * 100}%"
              ></div>
            </div>
            <span class="text-text-muted w-8 text-right text-xs">{effect.count}</span>
          </div>
        {/each}
      </div>

      {#if data.sideEffects.byMedication.length > 0}
        <h3 class="text-text-secondary mt-6 mb-2 text-sm font-medium">By Medication</h3>
        <div class="space-y-3">
          {#each data.sideEffects.byMedication as med}
            <div>
              <p class="text-sm font-medium">{med.medication}</p>
              <div class="mt-1 flex flex-wrap gap-1.5">
                {#each med.effects as eff}
                  <span class="rounded-full px-2.5 py-0.5 text-xs {toneClass('neutral', 'chip')}"
                    >{eff.name} ({eff.count})</span
                  >
                {/each}
              </div>
            </div>
          {/each}
        </div>
      {/if}

      {#if effectBuckets.length > 1}
        <h3 class="text-text-secondary mt-6 mb-2 text-sm font-medium">
          Per {detail.bucketDays === 7 ? "week" : "day"}
        </h3>
        <div class="flex h-20 gap-px">
          {#each effectBuckets as bucket (bucket.start)}
            <div class="flex h-full flex-1 flex-col justify-end">
              <div
                role="img"
                aria-label="{detail.bucketDays === 7 ? 'Week of ' : ''}{dayKeyLabel(
                  bucket.start,
                  dateFormat,
                )}: {plural(bucket.total, 'side effect')}{bucket.severe > 0
                  ? `, ${bucket.severe} severe`
                  : ''}"
                class="w-full rounded-t {toneClass('neutral', 'bar')}"
                style="height: {(bucket.total / maxEffectBucket) * 100}%"
                title="{dayKeyLabel(bucket.start, dateFormat)}: {bucket.total}"
              ></div>
            </div>
          {/each}
        </div>
        <div class="text-text-muted mt-1 flex justify-between text-[10px]" aria-hidden="true">
          <span>{dayKeyLabel(effectBuckets[0].start, dateFormat)}</span>
          <span>{dayKeyLabel(effectBuckets[effectBuckets.length - 1].start, dateFormat)}</span>
        </div>
      {/if}
    </GlassCard>
  {/if}

  <StockCard id="stock" stock={detail.stock} timezone={data.user.timezone} {dateFormat} />

  <ActivityTimeline
    id="recent"
    activity={detail.activity}
    timezone={data.user.timezone}
    {dateFormat}
    {timeFormat}
  />
</div>
