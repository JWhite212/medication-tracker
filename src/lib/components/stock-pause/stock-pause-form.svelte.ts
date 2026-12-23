import { tick } from "svelte";
import type { SubmitFunction } from "@sveltejs/kit";
import { applyAction } from "$app/forms";
import { invalidateAll } from "$app/navigation";
import { actionErrorMessage } from "$lib/utils/form-errors";
import { showToast } from "$components/ui/Toast.svelte";
import { focusIfLost, pageHeading } from "$components/dose-writes/focus-after";

/**
 * The one client path for a "pause until restocked" or "resume" form. All
 * four actions live on `/medications` and are posted from three pages, so
 * enhance's `update()` is no use here: it applies a result only while the
 * action's path matches the page the user is on (the reason dose writes do
 * not call it either). This reloads by hand and reports every outcome.
 *
 * It is not a dose write and takes no dose-write lock. Pausing and resuming
 * are transitions on the server, so a second press changes nothing; `pending`
 * only stops the same control being pressed twice.
 */

type Outcome = "paused" | "resumed";

/** What the toast says. `name` is given by a control that acts on one medication. */
export function stockPauseToast(outcome: Outcome, count: number, name?: string): string {
  if (outcome === "paused") {
    if (count === 0) return "Nothing is out of stock to pause.";
    if (name) return `${name} paused until restocked`;
    return count === 1
      ? "1 medication paused until restocked"
      : `${count} medications paused until restocked`;
  }
  if (name) return `${name} resumed`;
  if (count === 0) return "Nothing was paused.";
  return count === 1 ? "1 medication resumed" : `${count} medications resumed`;
}

export function createStockPauseForm(name?: () => string | undefined) {
  let pending = $state(false);

  const submit: SubmitFunction = ({ cancel }) => {
    if (pending) {
      cancel();
      return;
    }
    pending = true;
    return async ({ result }) => {
      try {
        if (result.type === "redirect") {
          await applyAction(result);
          return;
        }
        // Reload on a failure too: a 409 means this page was out of date
        // (restocked, archived or paused somewhere else), and left as it is
        // the same press gets the same refusal.
        await invalidateAll();
        if (result.type === "success") {
          const data = result.data as { stockPause?: Outcome; count?: number } | undefined;
          showToast(stockPauseToast(data?.stockPause ?? "paused", data?.count ?? 0, name?.()));
        } else {
          showToast(
            actionErrorMessage(result, "Could not change that. Please try again."),
            "error",
          );
        }
        // The pressed control usually goes with the state it changed. Park
        // focus on the page heading rather than leave it on <body>.
        await tick();
        focusIfLost(pageHeading);
      } finally {
        pending = false;
      }
    };
  };

  return {
    submit,
    get pending() {
      return pending;
    },
  };
}
