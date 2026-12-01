<!--
  SPDX-License-Identifier: AGPL-3.0-or-later
  SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

  Per-user notification preferences. Rules (what is muted, what batches into
  a digest, which channel) live in @holons/core/notifications; this page only
  renders and saves them in the user's own holon.
-->
<script lang="ts">
	import { apiFetch } from '$lib/native/api';
  import { holosphereStore } from '$lib/stores/holosphere';
  import { homeHolonId } from '$lib/stores/homeHolonId';
  import {
    EVENT_KINDS,
    defaultPreferences,
    isValidEmail,
    loadPreferences,
    savePreferences,
    type DigestFrequency,
    type EventKind,
    type NotificationDB,
    type NotificationPreferences,
  } from '@holons/core/notifications';

  const KIND_LABEL: Record<EventKind, string> = {
    invite: 'Invitations to join an organisation',
    task_assigned: 'Tasks assigned to me',
    due_soon: 'Things coming due',
    mention: 'Mentions',
  };

  let prefs: NotificationPreferences | null = null;
  let loadedFor: string | null = null;
  let status = '';
  let busy = false;

  $: db = $holosphereStore as unknown as NotificationDB | null;
  $: if (db && $homeHolonId && loadedFor !== $homeHolonId) {
    loadedFor = $homeHolonId;
    const id = $homeHolonId;
    loadPreferences(db, id)
      .then((p) => (prefs = p))
      .catch(() => (prefs = defaultPreferences(id)));
  }

  function toggleKind(kind: EventKind, on: boolean) {
    if (!prefs) return;
    const muted = new Set(prefs.mutedKinds);
    if (on) muted.delete(kind);
    else muted.add(kind);
    prefs = { ...prefs, mutedKinds: [...muted] };
  }

  async function save() {
    if (!prefs || !db || !$homeHolonId) return;
    busy = true;
    status = '';
    try {
      prefs = await savePreferences(db, $homeHolonId, prefs);
      status = 'Saved.';
    } catch {
      status = 'Could not save. Try again.';
    } finally {
      busy = false;
    }
  }

  async function sendTest() {
    if (!prefs?.email) return;
    busy = true;
    status = '';
    try {
      const res = await apiFetch('/api/notifications/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: prefs.email }),
      });
      status = res.ok
        ? 'Test message sent.'
        : res.status === 429
          ? 'Too many tests, try again later.'
          : 'Test message failed.';
    } catch {
      status = 'Test message failed.';
    } finally {
      busy = false;
    }
  }

  const digests: { value: DigestFrequency; label: string }[] = [
    { value: 'off', label: 'Send each notification immediately' },
    { value: 'daily', label: 'Daily digest' },
    { value: 'weekly', label: 'Weekly digest' },
  ];

  $: emailOk = !prefs?.email || isValidEmail(prefs.email);
</script>

<svelte:head>
  <title>Notification preferences</title>
</svelte:head>

<main class="wrap">
  <h1>Notification preferences</h1>

  {#if !$homeHolonId}
    <p>Sign in to manage your notifications.</p>
  {:else if !prefs}
    <p>Loading…</p>
  {:else}
    <form on:submit|preventDefault={save}>
      <fieldset>
        <legend>Channels</legend>
        <label>
          <input type="checkbox" bind:checked={prefs.channels.email} />
          Email
        </label>
        <label class="field">
          Email address
          <input
            type="email"
            autocomplete="email"
            bind:value={prefs.email}
            aria-invalid={!emailOk}
          />
        </label>
        {#if !emailOk}<p class="err">Enter a valid email address.</p>{/if}
        <button
          type="button"
          on:click={sendTest}
          disabled={busy || !prefs.email || !emailOk}
        >
          Send test email
        </button>
        <label>
          <input type="checkbox" bind:checked={prefs.channels.telegram} />
          Telegram (only if your account is linked to the bot)
        </label>
      </fieldset>

      <fieldset>
        <legend>Delivery</legend>
        {#each digests as d (d.value)}
          <label>
            <input type="radio" bind:group={prefs.digest} value={d.value} />
            {d.label}
          </label>
        {/each}
        <p class="hint">
          Invitations and due-soon reminders are always sent immediately.
        </p>
      </fieldset>

      <fieldset>
        <legend>Notify me about</legend>
        {#each EVENT_KINDS as kind (kind)}
          <label>
            <input
              type="checkbox"
              checked={!prefs.mutedKinds.includes(kind)}
              on:change={(e) => toggleKind(kind, e.currentTarget.checked)}
            />
            {KIND_LABEL[kind]}
          </label>
        {/each}
      </fieldset>

      <fieldset>
        <legend>Pause</legend>
        <label class="field">
          Mute everything until
          <input
            type="datetime-local"
            value={prefs.mutedUntil ? prefs.mutedUntil.slice(0, 16) : ''}
            on:change={(e) => {
              const v = e.currentTarget.value;
              prefs = {
                ...prefs!,
                mutedUntil: v ? new Date(v).toISOString() : undefined,
              };
            }}
          />
        </label>
      </fieldset>

      <button type="submit" disabled={busy || !emailOk}>Save</button>
      <span role="status">{status}</span>
    </form>
  {/if}
</main>

<style>
  .wrap {
    max-width: 40rem;
    margin: 2rem auto;
    padding: 0 1rem;
  }
  fieldset {
    margin: 0 0 1.25rem;
    padding: 0.75rem 1rem;
    border: 1px solid var(--border, #ccc);
    border-radius: 0.5rem;
  }
  label {
    display: block;
    margin: 0.4rem 0;
  }
  .field input {
    display: block;
    margin-top: 0.25rem;
    min-width: 16rem;
  }
  .hint {
    font-size: 0.85rem;
    opacity: 0.75;
  }
  .err {
    color: #b00020;
    font-size: 0.85rem;
  }
</style>
