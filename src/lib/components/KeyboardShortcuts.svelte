<script lang="ts">
  import { tick } from "svelte";
  import { goto } from "$app/navigation";
  import { trapTab } from "$lib/utils/focus-trap";
  import { findQuickLogForm } from "$lib/utils/quick-log";
  import IconButton from "$lib/components/ui/IconButton.svelte";

  let {
    medications = [],
    quickLog = true,
    editing = false,
  }: {
    medications?: Array<{ id: string; name: string }>;
    /**
     * Whether the page shows the Quick log chips. The 1–9 keys submit a chip's
     * form, so with the chips hidden they do nothing, and the help says how to
     * get them back rather than describing keys that cannot work.
     */
    quickLog?: boolean;
    /**
     * Whether the dashboard is being customised. Its sections are inert then,
     * but `requestSubmit()` ignores `inert` and no `aria-modal` is open, so
     * this is the one thing that stops 1–9 logging a dose behind the editor.
     */
    editing?: boolean;
  } = $props();

  let showHelp = $state(false);
  let helpEl: HTMLDivElement | undefined = $state();

  /**
   * Any focused control, not just text entry.
   *
   * The old check exempted input/textarea/select only, so pressing "n" while a
   * BUTTON had focus navigated away mid-task — and screen-reader users pass
   * single letters through constantly in browse mode. Scoping the shortcuts to
   * "nothing interactive is focused" is what WCAG 2.1.4 calls active-on-focus.
   */
  function isControlFocused(): boolean {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return false;
    if (el.isContentEditable) return true;
    return !!el.closest(
      'input, textarea, select, button, a[href], [role="button"], [tabindex]:not([tabindex="-1"])',
    );
  }

  /** Handle unmodified global shortcuts when focus is outside an interactive control. */
  function handleKeydown(e: KeyboardEvent) {
    // Without this, every shortcut below fires with a modifier held and calls
    // preventDefault: Cmd/Ctrl+N was swallowed and turned into an in-page
    // navigation instead of opening a browser window, and Cmd+1..9 (tab
    // switching) and Cmd+/ went the same way.
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    /**
     * While the help overlay is open it is a modal, so Tab and Escape belong to
     * it and must be handled BEFORE the isControlFocused() guard below.
     *
     * That guard exists to stop single-letter shortcuts firing at a focused
     * control, but it also matches this dialog's own Close button — and, with no
     * Tab trap, any background control Tab had escaped to. Once focus left the
     * dialog, its keydown no longer bubbled through the backdrop's handler and
     * the guard swallowed Escape here, so the overlay could not be closed at all.
     */
    if (showHelp) {
      if (e.key === "Escape") {
        e.preventDefault();
        showHelp = false;
        return;
      }
      if (e.key === "Tab" && helpEl) {
        trapTab(helpEl, e);
        return;
      }
      // "?" closes its own overlay, as the overlay's own help row says. It has
      // to be answered here: opening the overlay focuses its Close button, so
      // the isControlFocused() guard below always swallowed it.
      // Not on an auto-repeat: holding "?" fires repeats right after the
      // keydown that opened the overlay, and they would close it again.
      if (e.key === "?" && !e.repeat) {
        e.preventDefault();
        showHelp = false;
        return;
      }
    }

    // A held key repeats its keydown. Without this, holding a digit logged the
    // same medication again the moment the 700ms write cooldown ran out.
    if (e.repeat) return;

    // Nothing fires behind an open dialog. isControlFocused() below exempts
    // [tabindex="-1"], and every modal panel here is exactly that (ui/Modal,
    // this overlay, the mobile menu), so with focus on a panel 1–9 logged a
    // dose and n navigated away behind the edit dialog. Closing this
    // component's own overlay with `?` is answered above, before this.
    if (document.querySelector('[aria-modal="true"]')) return;

    if (isControlFocused()) return;

    if (e.key === "?") {
      e.preventDefault();
      showHelp = !showHelp;
      return;
    }

    if (e.key === "n") {
      e.preventDefault();
      // goto, not location.href: a full document reload discards the client
      // router and costs a cold server render for an in-app navigation.
      goto("/medications/new");
      return;
    }

    if (e.key === "/") {
      e.preventDefault();
      const input = document.querySelector<HTMLInputElement | HTMLSelectElement>(
        'select, input[type="date"], input[type="text"], input[type="search"]',
      );
      if (input) input.focus();
      return;
    }

    const num = parseInt(e.key);
    if (!editing && quickLog && num >= 1 && num <= 9 && medications.length > 0) {
      const idx = num - 1;
      if (idx < medications.length) {
        e.preventDefault();
        // The chip's form only, matched on the medication id rather than the
        // form's position. Due cards render `?/logDose` forms too, and "Took
        // it at" records a PAST instant; positional coupling could log the
        // wrong medication, which for a dosing control is the worst available
        // failure. requestSubmit() runs the chip's DoseActionForm enhance, so
        // a key press goes through the same write lock as a tap.
        const form = findQuickLogForm(document, medications[idx].id);
        if (form) form.requestSubmit();
      }
    }
  }

  // The overlay is an aria-modal dialog; without this it opened behind the
  // user's focus, exactly as ui/Modal did.
  $effect(() => {
    if (showHelp) tick().then(() => helpEl?.querySelector("button")?.focus());
  });

  const LOG_SHORTCUT = {
    keys: ["1-9"],
    description: "Log a medication now, by its position in the chip list",
  };
  const NUMBERS_OFF = {
    keys: ["1-9"],
    description: "Number shortcuts need Quick log on your dashboard",
    href: "/settings/dashboard?from=dashboard",
  };
  const NUMBERS_PAUSED = {
    keys: ["1-9"],
    description: "Shortcuts are paused while you customise",
  };
  const shortcuts: Array<{ keys: string[]; description: string; href?: string }> = $derived([
    editing ? NUMBERS_PAUSED : quickLog ? LOG_SHORTCUT : NUMBERS_OFF,
    { keys: ["n"], description: "Add new medication" },
    { keys: ["/"], description: "Focus first filter input" },
    { keys: ["?"], description: "Toggle this help overlay" },
    { keys: ["Esc"], description: "Close this overlay" },
  ]);
</script>

<svelte:window onkeydown={handleKeydown} />

{#if showHelp}
  <div
    class="bg-scrim fixed inset-0 z-50 flex items-center justify-center backdrop-blur-sm"
    onclick={(e) => {
      if (e.target === e.currentTarget) showHelp = false;
    }}
    onkeydown={(e) => {
      if (e.key === "Escape") showHelp = false;
    }}
    role="dialog"
    aria-modal="true"
    aria-label="Keyboard shortcuts"
    tabindex="-1"
  >
    <!-- tabindex="-1" satisfies trapTab's contract: with nothing tabbable inside
         it re-focuses the container rather than letting Tab leave the dialog. -->
    <div
      bind:this={helpEl}
      tabindex="-1"
      class="border-glass-border bg-surface-raised w-full max-w-sm rounded-xl border p-6 shadow-2xl"
    >
      <div class="mb-4 flex items-center justify-between">
        <h2 class="text-text-primary text-lg font-semibold">Keyboard Shortcuts</h2>
        <IconButton label="Close" size="sm" onclick={() => (showHelp = false)}>
          <svg
            aria-hidden="true"
            class="h-5 w-5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </IconButton>
      </div>
      <div class="space-y-3">
        {#each shortcuts as shortcut}
          <div class="flex items-center justify-between">
            {#if shortcut.href}
              <a href={shortcut.href} class="text-accent-ink text-sm underline">
                {shortcut.description}
              </a>
            {:else}
              <span class="text-text-secondary text-sm">{shortcut.description}</span>
            {/if}
            <div class="flex gap-1">
              {#each shortcut.keys as key}
                <kbd
                  class="border-glass-border bg-glass text-text-primary rounded-md border px-2 py-1 font-mono text-xs"
                >
                  {key}
                </kbd>
              {/each}
            </div>
          </div>
        {/each}
      </div>
    </div>
  </div>
{/if}
