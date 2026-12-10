<script lang="ts" module>
  // A jump link at rest. Exported because the landing-page walkthrough draws
  // this row without mounting it; hover and the focus ring stay here.
  export const SECTION_LINK_LOOK =
    "border-border-strong text-text-secondary inline-flex h-9 items-center rounded-full border px-3 text-sm font-medium whitespace-nowrap";
</script>

<script lang="ts">
  import { FOCUS_RING } from "$components/ui/Button.svelte";

  // In-page links to the sections that are actually on the page: a section
  // that renders nothing for this account is not offered.
  let { sections }: { sections: readonly { id: string; label: string }[] } = $props();
</script>

{#if sections.length > 1}
  <nav aria-label="Analytics sections" class="-mx-1 overflow-x-auto px-1 py-1">
    <ul class="flex w-max gap-2" role="list">
      {#each sections as section (section.id)}
        <li>
          <a
            href="#{section.id}"
            class="{SECTION_LINK_LOOK} hover:bg-surface-overlay transition-colors {FOCUS_RING}"
          >
            {section.label}
          </a>
        </li>
      {/each}
    </ul>
  </nav>
{/if}
