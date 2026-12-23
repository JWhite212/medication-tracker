<script lang="ts">
  import { SUPPORTED_TIMEZONES } from "$lib/utils/timezones";
  import { enhance } from "$app/forms";
  import Alert from "$lib/components/ui/Alert.svelte";
  import Button from "$lib/components/ui/Button.svelte";
  import GlassCard from "$lib/components/ui/GlassCard.svelte";
  import Input from "$lib/components/ui/Input.svelte";

  let { data, form } = $props();

  const timezones = SUPPORTED_TIMEZONES;
</script>

<svelte:head>
  <title>Settings — MedTracker</title>
</svelte:head>

<div class="mx-auto w-full max-w-2xl space-y-6">
  <h1 tabindex="-1" class="text-2xl font-bold">Settings</h1>

  <GlassCard>
    <h2 class="mb-4 text-lg font-semibold">Profile</h2>

    <div role="status">
      {#if form?.success}
        <Alert tone="happened" title="Settings saved successfully." class="mb-4" />
      {/if}
    </div>

    <form method="POST" use:enhance class="space-y-4">
      <Input
        label="Display Name"
        name="name"
        value={form?.name ?? data.user.name}
        required
        error={form?.errors?.name?.[0] ?? ""}
      />

      <div>
        <label for="timezone" class="mb-1 block text-sm font-medium">Timezone</label>
        <!-- Both attributes use the same guard as the message below, so the
             select only points at timezone-error while that element is
             rendered. -->
        <select
          id="timezone"
          name="timezone"
          aria-invalid={form?.errors?.timezone?.[0] ? "true" : undefined}
          aria-describedby={form?.errors?.timezone?.[0] ? "timezone-error" : undefined}
          class="border-border-strong bg-surface-raised text-text-primary focus:border-accent-ink focus:ring-accent-ink w-full rounded-lg border px-4 py-2.5 focus:ring-1 focus:outline-none"
        >
          {#each timezones as tz}
            <option value={tz} selected={tz === (form?.timezone ?? data.user.timezone)}>
              {tz}
            </option>
          {/each}
        </select>
        {#if form?.errors?.timezone?.[0]}
          <p id="timezone-error" class="text-danger-ink mt-1 text-sm" role="alert">
            {form.errors.timezone[0]}
          </p>
        {/if}
      </div>

      <Button variant="primary" type="submit">Save Changes</Button>
    </form>
  </GlassCard>

  <GlassCard>
    <h2 class="mb-4 text-lg font-semibold">Account</h2>
    <div class="space-y-3">
      <a
        href="/settings/security"
        class="border-glass-border hover:bg-surface-raised flex items-center justify-between rounded-lg border px-4 py-3 transition-colors"
      >
        <div>
          <p class="font-medium">Security</p>
          <p class="text-text-muted text-sm">Password and active sessions</p>
        </div>
        <span class="text-text-muted">›</span>
      </a>

      <a
        href="/settings/appearance"
        class="border-glass-border hover:bg-surface-raised flex items-center justify-between rounded-lg border px-4 py-3 transition-colors"
      >
        <div>
          <p class="font-medium">Appearance</p>
          <p class="text-text-muted text-sm">Colours, date format, and display density</p>
        </div>
        <span class="text-text-muted">›</span>
      </a>

      <a
        href="/settings/dashboard"
        class="border-glass-border hover:bg-surface-raised flex items-center justify-between rounded-lg border px-4 py-3 transition-colors"
      >
        <div>
          <p class="font-medium">Dashboard</p>
          <p class="text-text-muted text-sm">Section order and what's shown</p>
        </div>
        <span class="text-text-muted">›</span>
      </a>

      <a
        href="/settings/notifications"
        class="border-glass-border hover:bg-surface-raised flex items-center justify-between rounded-lg border px-4 py-3 transition-colors"
      >
        <div>
          <p class="font-medium">Notifications</p>
          <p class="text-text-muted text-sm">Email reminders and alerts</p>
        </div>
        <span class="text-text-muted">›</span>
      </a>

      <a
        href="/settings/data"
        class="border-glass-border hover:bg-surface-raised flex items-center justify-between rounded-lg border px-4 py-3 transition-colors"
      >
        <div>
          <p class="font-medium">Data Management</p>
          <p class="text-text-muted text-sm">Export, import, and account deletion</p>
        </div>
        <span class="text-text-muted">›</span>
      </a>

      <a
        href="/settings/privacy"
        class="border-glass-border hover:bg-surface-raised flex items-center justify-between rounded-lg border px-4 py-3 transition-colors"
      >
        <div>
          <p class="font-medium">Privacy & Data</p>
          <p class="text-text-muted text-sm">
            What's stored, exports, audit log, wipe slices, revoke sessions
          </p>
        </div>
        <span class="text-text-muted">›</span>
      </a>
    </div>
  </GlassCard>
</div>
