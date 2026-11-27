<script lang="ts">
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // Accepting an organization invitation. The token rides in the URL
  // fragment (never sent to a server); core/org signs the redemption with
  // it as the signed-in key, and the organization's admins seat that key.
  // On a members-only tenant relay the fragment also carries a NIP-43 claim:
  // core joins the relay with it first, so this key can read the invite.
  import { getContext, onMount } from 'svelte';
  import { page } from '$app/stores';
  import type { HoloSphere } from 'holosphere';
  import { inviteLanding, inviteStatus, joinWithInvite, redeemInvite, type Invite, type Organization } from '@holons/core/org';

  const holosphere = getContext('holosphere') as HoloSphere;

  let org = $state<Organization | null>(null);
  let invite = $state<Invite | null>(null);
  let token = $state('');
  let claim = $state('');
  let name = $state('');
  let loading = $state(true);
  let error = $state('');
  let done = $state(false);
  let busy = $state(false);

  const orgId = $derived($page.params.org ?? '');
  const inviteId = $derived($page.params.inviteId ?? '');

  onMount(async () => {
    const fragment = new URLSearchParams(location.hash.replace(/^#/, ''));
    token = fragment.get('token') ?? '';
    claim = fragment.get('claim') ?? '';
    try {
      if (token && claim) await joinWithInvite(holosphere, { token, claim });
      const landing = await inviteLanding(holosphere, orgId, inviteId);
      org = landing?.organization ?? null;
      invite = landing?.invite ?? null;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  });

  async function accept() {
    busy = true;
    error = '';
    try {
      await redeemInvite(holosphere, { org: orgId, inviteId, token, claim: claim || null, name });
      done = true;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>Invitation</title>
</svelte:head>

<div class="wrap">
  <section class="card">
    {#if loading}
      <p class="muted">Loading the invitation…</p>
    {:else if !org}
      <h1>Invitation not found</h1>
      <p class="muted">This link does not point at an organization this app can read yet. Try again in a moment.</p>
    {:else if done}
      <h1>Request sent</h1>
      <p>
        You asked to join <strong>{org.name}</strong>. As soon as one of its admins opens the admin area, your key is
        seated and the organization appears in your holons.
      </p>
      <a class="button" href={`/${org.id}`}>Open {org.name}</a>
    {:else}
      <h1>Join {org.name}</h1>
      {#if invite}
        <p class="muted">As {invite.role}{invite.team ? ' in a team' : ''} · invited for {invite.email}</p>
        {#if inviteStatus(invite) !== 'pending'}
          <p class="error">This invitation is {inviteStatus(invite)}.</p>
        {/if}
      {/if}
      {#if !token}
        <p class="error">The link is incomplete: open the full link from the email.</p>
      {:else}
        <form onsubmit={(e) => { e.preventDefault(); accept(); }}>
          <label>Your name <input bind:value={name} placeholder="How colleagues will see you" /></label>
          <button disabled={busy || (!!invite && inviteStatus(invite) !== 'pending')}>Accept invitation</button>
        </form>
      {/if}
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
  form { display: grid; gap: 0.75rem; }
  label { display: grid; gap: 0.25rem; }
  input { background: #111827; border: 1px solid #374151; border-radius: 0.5rem; padding: 0.5rem; color: inherit; min-height: 44px; }
  button, .button { background: #4f46e5; color: #fff; border-radius: 0.5rem; padding: 0.5rem 1rem; min-height: 44px; text-align: center; }
  button:disabled { opacity: 0.5; }
</style>
