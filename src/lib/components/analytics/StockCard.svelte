<script lang="ts">
  import GlassCard from "$components/ui/GlassCard.svelte";
  import Sparkline from "$components/Sparkline.svelte";
  import { needsYear, plural, signed } from "$lib/utils/analytics-format";
  import { toneClass } from "$lib/utils/status-tone";
  import { formatUserDate, isoDayKey, type DateFormat } from "$lib/utils/time";

  type Entry = {
    medicationId: string;
    medicationName: string;
    colour: string;
    currentCount: number | null;
    refills: number;
    refillUnits: number;
    lastRefillAt: Date | null;
    adjustments: number;
    dosesDeducted: number;
    levels: number[];
  };

  let {
    id,
    stock,
    timezone,
    dateFormat,
    todayKey,
  }: {
    id: string;
    stock: Entry[];
    timezone: string;
    dateFormat: DateFormat;
    /** The account's civil day right now: a refill in another year shows it. */
    todayKey?: string;
  } = $props();

  // What the ledger recorded, as a sentence. Each part appears only when it
  // happened. The fallback says "net" because a dose logged and then deleted
  // leaves two ledger rows that cancel: changes were recorded, the sum is 0.
  function history(entry: Entry): string {
    const parts: string[] = [];
    if (entry.refills > 0) {
      const when = entry.lastRefillAt
        ? `, last on ${formatUserDate(entry.lastRefillAt, timezone, dateFormat, {
            year: needsYear([isoDayKey(entry.lastRefillAt, timezone)], todayKey),
          })}`
        : "";
      parts.push(`${plural(entry.refills, "refill")} (${signed(entry.refillUnits)})${when}`);
    }
    // The figure is a NET and can be negative: a dose logged before this
    // period and removed inside it, or edited down to a smaller quantity,
    // leaves only what it gave back. That reads as returned, never as
    // "-1 taken", and not as "removed": an edit removes no dose.
    if (entry.dosesDeducted > 0) {
      parts.push(`${entry.dosesDeducted} taken from stock by doses`);
    } else if (entry.dosesDeducted < 0) {
      parts.push(`${-entry.dosesDeducted} returned to stock by dose changes`);
    }
    if (entry.adjustments > 0) parts.push(plural(entry.adjustments, "manual adjustment"));
    return parts.length > 0 ? parts.join(" · ") : "No net stock change recorded in this period";
  }
</script>

<!-- Counts are reported in the neutral ink. Whether a medication is running
     low is the Refills card's call (dashboard and Medications), not this one's. -->
{#if stock.length > 0}
  <GlassCard>
    <h2 {id} class="mb-1 scroll-mt-6 text-lg font-semibold">Stock and refills</h2>
    <p class="text-text-muted mb-4 text-xs">
      From the stock history. A count typed into a medication's form is not recorded there.
    </p>
    <ul class="space-y-5" role="list">
      {#each stock as entry (entry.medicationId)}
        <li>
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span
              class="h-2.5 w-2.5 shrink-0 rounded-full"
              style="background-color: {entry.colour}"
              aria-hidden="true"
            ></span>
            <span class="font-medium">{entry.medicationName}</span>
            <span class="text-text-secondary ml-auto tabular-nums">
              {entry.currentCount === null ? "Stock not tracked" : `${entry.currentCount} in stock`}
            </span>
          </div>
          <p class="text-text-muted mt-1 text-xs">{history(entry)}</p>
          {#if entry.levels.length > 1}
            <div class="{toneClass('neutral', 'text')} mt-2">
              <Sparkline
                values={entry.levels}
                height={28}
                fill={false}
                ariaLabel="{entry.medicationName}: stock level after each recorded change"
              />
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </GlassCard>
{/if}
