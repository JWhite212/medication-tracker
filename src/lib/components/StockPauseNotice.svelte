<script lang="ts">
  import { enhance } from "$app/forms";
  import type { StockPauseSummary } from "$lib/types";
  import Alert from "$components/ui/Alert.svelte";
  import Button from "$components/ui/Button.svelte";
  import { createStockPauseForm } from "$components/stock-pause/stock-pause-form.svelte";

  /**
   * "Pause until restocked", for every out-of-stock medication at once. Two
   * neutral notes, each rendered only when it has something to say: an offer
   * to pause what is out of stock, and a record of what is paused with a way
   * back. Neutral, not amber: running out is already the Refills card's
   * amber row, and neither of these is a warning.
   *
   * Renders nothing when both lists are empty, so the call site does not wrap
   * it in an `{#if}`.
   */
  let { summary, class: className = "" }: { summary: StockPauseSummary; class?: string } = $props();

  const pauseForm = createStockPauseForm();
  const resumeForm = createStockPauseForm();

  function names(entries: StockPauseSummary["paused"]): string {
    const list = entries.map((e) => e.name);
    if (list.length <= 2) return list.join(" and ");
    return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
  }

  const outOfStock = $derived(summary.outOfStock);
  const paused = $derived(summary.paused);
</script>

{#if outOfStock.length > 0 || paused.length > 0}
  <div class={["space-y-3", className]} data-stock-pause-notice>
    {#if outOfStock.length > 0}
      <Alert
        tone="neutral"
        title={outOfStock.length === 1
          ? `${outOfStock[0].name} is out of stock`
          : `${outOfStock.length} medications are out of stock`}
      >
        {#if outOfStock.length > 1}{names(outOfStock)}.{/if}
        Pause {outOfStock.length === 1 ? "it" : "them"} to stop showing doses as due and sending dose
        reminders until you restock.
        {#snippet action()}
          <form method="POST" action="/medications?/pauseOutOfStock" use:enhance={pauseForm.submit}>
            <Button type="submit" size="sm" pending={pauseForm.pending} pendingLabel="Pausing…">
              Pause until restocked
            </Button>
          </form>
        {/snippet}
      </Alert>
    {/if}
    {#if paused.length > 0}
      <Alert
        tone="neutral"
        title={paused.length === 1
          ? `${paused[0].name} is paused until restocked`
          : `${paused.length} medications are paused until restocked`}
      >
        {#if paused.length > 1}{names(paused)}.{/if}
        No doses show as due and no dose reminders are sent. {paused.length === 1
          ? "It resumes"
          : "Each resumes"} when you record new stock.
        {#snippet action()}
          <form method="POST" action="/medications?/resumePaused" use:enhance={resumeForm.submit}>
            <Button type="submit" size="sm" pending={resumeForm.pending} pendingLabel="Resuming…">
              {paused.length === 1 ? "Resume now" : "Resume all now"}
            </Button>
          </form>
        {/snippet}
      </Alert>
    {/if}
  </div>
{/if}
