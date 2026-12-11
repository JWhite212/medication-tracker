<script lang="ts">
  import GlassCard from "$components/ui/GlassCard.svelte";
  import { WEEKDAY_SHORT, dayRangeLabel, plural } from "$lib/utils/analytics-format";
  import type { DateFormat } from "$lib/utils/time";

  type Run = { days: number; fromKey: string; toKey: string } | null;

  let {
    id,
    streak,
    runs,
    weekdayAdherence,
    weekdayAdherenceOmits = false,
    skipsByWeekday,
    dateFormat,
    todayKey,
  }: {
    id: string;
    streak: number;
    runs: { totalDays: number; activeDays: number; longestStreak: Run; longestBreak: Run };
    weekdayAdherence: { dayOfWeek: number; adherence: number | null; days: number }[];
    /** A medication on an interval longer than a day was left out of the weekdays. */
    weekdayAdherenceOmits?: boolean;
    skipsByWeekday: number[];
    dateFormat: DateFormat;
    /** The account's civil day right now: dates outside its year show theirs. */
    todayKey?: string;
  } = $props();

  const hasWeekdays = $derived(weekdayAdherence.some((d) => d.adherence !== null));
  const skippedDays = $derived(
    skipsByWeekday.map((count, dow) => ({ count, dow })).filter((d) => d.count > 0),
  );

  const facts = $derived([
    { label: "Current streak", value: plural(streak, "day"), note: "Days in a row with a dose" },
    {
      label: "Longest run",
      value: runs.longestStreak ? plural(runs.longestStreak.days, "day") : "—",
      note: runs.longestStreak
        ? dayRangeLabel(runs.longestStreak.fromKey, runs.longestStreak.toKey, dateFormat, todayKey)
        : "No doses in this period",
    },
    {
      label: "Days with a dose",
      value: `${runs.activeDays} of ${runs.totalDays}`,
      note: "Any medication",
    },
    {
      label: "Longest break",
      value: runs.longestBreak ? plural(runs.longestBreak.days, "day") : "None",
      note: runs.longestBreak
        ? dayRangeLabel(runs.longestBreak.fromKey, runs.longestBreak.toKey, dateFormat, todayKey)
        : "No dose-free days between doses",
    },
  ]);
</script>

{#if runs.totalDays > 0}
  <GlassCard>
    <h2 {id} class="mb-4 scroll-mt-6 text-lg font-semibold">Consistency</h2>
    <dl class="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-4">
      {#each facts as fact (fact.label)}
        <div>
          <dt class="text-text-secondary text-xs">{fact.label}</dt>
          <dd class="text-text-primary mt-1 text-xl font-bold">{fact.value}</dd>
          <dd class="text-text-muted mt-0.5 text-xs">{fact.note}</dd>
        </div>
      {/each}
    </dl>

    {#if hasWeekdays}
      <h3 class="text-text-secondary mt-6 mb-3 text-sm font-medium">
        Average adherence by weekday
      </h3>
      <div class="flex h-28 gap-2">
        {#each weekdayAdherence as day (day.dayOfWeek)}
          <div class="flex h-full flex-1 flex-col items-center gap-1">
            <span class="text-text-secondary text-[10px] tabular-nums">
              {day.adherence === null ? "—" : `${day.adherence}%`}
            </span>
            <!-- The bar's height is a share of THIS box, which is what is left
                 of the column once the two labels have taken their lines. -->
            <div class="flex min-h-0 w-full flex-1 flex-col justify-end">
              <div
                role="img"
                aria-label="{WEEKDAY_SHORT[day.dayOfWeek]}: {day.adherence === null
                  ? 'nothing scheduled'
                  : `${day.adherence}% over ${plural(day.days, 'day')}`}"
                class="bg-accent/70 w-full rounded-t"
                style="height: {day.adherence ?? 0}%"
              ></div>
            </div>
            <span class="text-text-muted text-[10px]">{WEEKDAY_SHORT[day.dayOfWeek]}</span>
          </div>
        {/each}
      </div>
      {#if weekdayAdherenceOmits}
        <p class="text-text-muted mt-3 text-xs">
          Medications taken every few days, with no set weekday, are left out of this chart.
        </p>
      {/if}
    {/if}

    {#if skippedDays.length > 0}
      <h3 class="text-text-secondary mt-6 mb-2 text-sm font-medium">Skipped doses by weekday</h3>
      <p class="text-text-primary text-sm">
        {skippedDays.map((d) => `${WEEKDAY_SHORT[d.dow]} ${d.count}`).join(" · ")}
      </p>
    {/if}
  </GlassCard>
{/if}
