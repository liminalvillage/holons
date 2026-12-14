<script lang="ts">
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // /apps/connect — "Sign in with Holons" for another app (KronOS, KairOS…).
  // The layout signs the person in first and brings them back here. Which app
  // asks, and where it returns, come from /api/auth/app, which checks both
  // against HOLONS_APP_CLIENTS; the page never follows a link it was handed.
  // Allow sends the browser back with a sealed code the app exchanges for a
  // connection to this server's signer ($lib/server/auth/apps.ts).
  import { onMount } from 'svelte';
  import { page } from '$app/stores';

  interface Info {
    appName: string;
    returnHost: string;
    signer: boolean;
  }

  const q = $derived($page.url.searchParams);
  const app = $derived(q.get('app') ?? '');
  const redirectUri = $derived(q.get('redirect_uri') ?? '');
  const challenge = $derived(q.get('challenge') ?? '');
  const appState = $derived(q.get('state') ?? '');
  let info = $state<Info | null>(null);
  let loading = $state(true);
  let busy = $state(false);
  let error = $state('');

  onMount(async () => {
    try {
      const res = await fetch(
        `/api/auth/app?app=${encodeURIComponent(app)}&redirectUri=${encodeURIComponent(redirectUri)}`
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `The server answered ${res.status}`);
      info = body as Info;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  });

  async function answer(allow: boolean) {
    busy = true;
    error = '';
    try {
      const res = await fetch('/api/auth/app', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ app, redirectUri, challenge, state: appState, allow })
      });
      const body = await res.json().catch(() => ({}));
      // The server built this from the configured redirect, never from the link.
      const to = typeof body.redirect === 'string' ? body.redirect : '';
      if (!res.ok || !to) throw new Error(body.error ?? `The server answered ${res.status}`);
      location.href = to;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>Sign in with Holons</title>
</svelte:head>

<div class="wrap">
  <section class="card">
    {#if loading}
      <p class="muted">Checking which app is asking…</p>
    {:else if info && !info.signer}
      <h1>{info.appName} cannot sign in here</h1>
      <p class="muted">This server does not keep keys for its users. Use your own signer app in {info.appName} instead.</p>
    {:else if info}
      <h1>Allow {info.appName} to act as you?</h1>
      <p>
        {info.appName} will read and write your holons as you. Your key stays on this server: every signature goes
        through its signer, and signing out everywhere ends the connection.
      </p>
      <p class="muted">It returns to <strong>{info.returnHost}</strong>. Continue only if you started this from {info.appName}.</p>
      <div class="actions">
        <button onclick={() => answer(true)} disabled={busy}>{busy ? 'Connecting…' : 'Allow'}</button>
        <button class="secondary" onclick={() => answer(false)} disabled={busy}>Cancel</button>
      </div>
    {:else}
      <h1>This link does not work</h1>
      <p class="muted">Go back to the app you are signing in to and start again.</p>
    {/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
  </section>
</div>

<style>
  .wrap { display: grid; place-items: center; min-height: 60vh; padding: 1rem; color: #e5e7eb; }
  .card { background: #1f2937; border-radius: 0.75rem; padding: 1.5rem; max-width: 32rem; width: 100%; display: grid; gap: 0.75rem; }
  h1 { font-size: 1.4rem; font-weight: 700; }
  .muted { color: #9ca3af; font-size: 0.9rem; }
  .error { color: #fca5a5; }
  .actions { display: flex; gap: 0.75rem; align-items: center; }
  button { background: #4f46e5; color: #fff; border-radius: 0.5rem; padding: 0.5rem 1rem; min-height: 44px; }
  button:disabled { opacity: 0.5; }
  .secondary { background: transparent; color: #c7d2fe; }
</style>
