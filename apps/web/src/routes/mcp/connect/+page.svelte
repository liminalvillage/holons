<script lang="ts">
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // /mcp/connect — "Sign in with Holons" for a remote MCP client (Claude and
  // others) connecting through packages/mcp-ui. The layout signs the person
  // in first and brings them back here. The link carries only `return_to`;
  // who is asking comes from /api/auth/mcp, which checks that URL and asks the
  // MCP server itself. Every link on this page is one the server checked. On
  // Allow, the tenant signer authorizes the MCP server's client key for this
  // person, and the browser goes back to finish the OAuth flow.
  import { onMount } from 'svelte';
  import { page } from '$app/stores';

  interface Info {
    clientName: string;
    redirectHost: string;
    mcpHost: string;
    cancel: string;
  }

  const returnTo = $derived($page.url.searchParams.get('return_to') ?? '');
  let info = $state<Info | null>(null);
  let loading = $state(true);
  let busy = $state(false);
  let error = $state('');

  /** Only an http(s) URL the server answered with may become a link. */
  const safeHref = (u: string) => (/^https?:\/\//i.test(u) ? u : '');

  onMount(async () => {
    try {
      const res = await fetch(`/api/auth/mcp?returnTo=${encodeURIComponent(returnTo)}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `The server answered ${res.status}`);
      info = body as Info;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  });

  async function allow() {
    busy = true;
    error = '';
    try {
      const res = await fetch('/api/auth/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ returnTo }),
      });
      const body = await res.json().catch(() => ({}));
      const to = typeof body.redirect === 'string' ? safeHref(body.redirect) : '';
      if (!res.ok || !to) throw new Error(body.error ?? `The server answered ${res.status}`);
      location.href = to;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>Connect an MCP client</title>
</svelte:head>

<div class="wrap">
  <section class="card">
    {#if loading}
      <p class="muted">Checking who is asking…</p>
    {:else if info}
      <h1>Allow {info.clientName} to act as you?</h1>
      <p>
        It will read and write your holons as you, through <strong>{info.mcpHost}</strong>. Every signature still goes
        through this server's signer, and signing out everywhere ends the connection.
      </p>
      {#if info.redirectHost}
        <p class="muted">It returns to <strong>{info.redirectHost}</strong>. Continue only if you started this from that app.</p>
      {/if}
      <div class="actions">
        <button onclick={allow} disabled={busy}>{busy ? 'Connecting…' : 'Allow'}</button>
        {#if safeHref(info.cancel)}<a class="secondary" href={safeHref(info.cancel)}>Cancel</a>{/if}
      </div>
    {:else}
      <h1>This link does not work</h1>
      <p class="muted">Go back to the app you are connecting and start again.</p>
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
  .secondary { color: #c7d2fe; min-height: 44px; display: inline-flex; align-items: center; }
</style>
