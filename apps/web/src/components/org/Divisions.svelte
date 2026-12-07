<script lang="ts">
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // An organization's divisions: the organizations inside it, each with its
  // own people, invites and modules. Lists them as links into each one and,
  // for those who may (`org.divisions`, an admin), creates a new one. What a
  // division is, who may create one and what flows between the two is
  // `@holons/core/org`'s (divisions.ts); this only renders it.
  import { getContext } from "svelte";
  import { goto } from "$app/navigation";
  import type { HoloSphere } from "holosphere";
  import { createDivision, divisionsAvailable, mayInOrg, myRank, readDivisions, type Division } from "@holons/core/org";
  import { rememberHolon } from "@holons/core/holons";
  import { nostrPublicKey } from "$lib/stores/nostr";

  interface Props {
    holonId: string;
    orgName: string;
    /** Called with the count once loaded (a parent hides an empty card from people who cannot add to it). */
    onLoaded?: (count: number, mayCreate: boolean) => void;
  }
  let { holonId, orgName, onLoaded }: Props = $props();

  const holosphere = getContext("holosphere") as HoloSphere;

  let loading = $state(true);
  let divisions = $state<Division[]>([]);
  let mayCreate = $state(false);
  // A division is a federation link; a deployment that keeps federation off has none.
  const available = $derived(divisionsAvailable(holosphere));
  let name = $state("");
  let creating = $state(false);
  let error = $state("");

  async function load(id: string) {
    loading = true;
    const [list, rank] = await Promise.all([
      readDivisions(holosphere, id).catch(() => []),
      myRank(holosphere, id).catch(() => null),
    ]);
    if (id !== holonId) return;
    divisions = list;
    mayCreate = mayInOrg(rank, "org.divisions");
    loading = false;
    onLoaded?.(list.length, mayCreate);
  }

  $effect(() => {
    if (holonId && holosphere) load(holonId);
  });

  async function create(e: SubmitEvent) {
    e.preventDefault();
    if (!name.trim() || creating) return;
    creating = true;
    error = "";
    try {
      const division = await createDivision(holosphere, holonId, { name });
      // Keep it in the person's list so the switcher finds it again.
      const me = $nostrPublicKey;
      if (me) await rememberHolon(holosphere, me, { id: division.id, name: division.name }).catch(() => {});
      name = "";
      await goto(`/${division.id}`);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      creating = false;
    }
  }
</script>

<section class="card" aria-labelledby="divisions-title" aria-busy={loading}>
  <div class="head">
    <div>
      <h2 id="divisions-title">Divisions</h2>
      <p class="muted">
        Business units, subsidiaries or regional offices inside {orgName}. Each division runs itself, with its own
        people, invites and modules. Its tasks and schedule roll up to {orgName}, and {orgName}'s announcements reach it.
      </p>
    </div>
    {#if divisions.length}<span class="pill">{divisions.length}</span>{/if}
  </div>

  {#if loading}
    <p class="muted">Loading divisions…</p>
  {:else if divisions.length}
    <ul class="list">
      {#each divisions as d (d.id)}
        <li>
          <a class="item" href={`/${d.id}`}>
            <span class="item__mark" aria-hidden="true">{d.name.slice(0, 1).toUpperCase()}</span>
            <span class="item__name">{d.name}</span>
            <span class="sr-only">— open division</span>
            <span class="item__go" aria-hidden="true">→</span>
          </a>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="muted empty">No divisions yet.</p>
  {/if}

  {#if mayCreate && !available}
    <p class="muted note">
      Divisions are not switched on for this workspace yet. Whoever runs your Holons installation can enable them.
    </p>
  {:else if mayCreate}
    <form class="form" onsubmit={create}>
      <label class="sr-only" for="division-name">Division name</label>
      <input id="division-name" class="input" placeholder="Division name, e.g. Sales Europe" bind:value={name} autocomplete="off" />
      <button class="btn" type="submit" disabled={!name.trim() || creating}>
        {creating ? "Creating…" : "Create division"}
      </button>
    </form>
    <p class="muted hint">You will own the new division. {orgName}'s owners and admins keep their role in it.</p>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
  {/if}
</section>

<style>
  .card {
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-xl, 0.75rem);
    padding: var(--spacing-5, 1.25rem);
    display: flex;
    flex-direction: column;
    gap: var(--spacing-3, 0.75rem);
    color: var(--color-text-primary);
  }
  .head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.75rem;
  }
  h2 {
    margin: 0;
    font-size: 1.0625rem;
    font-weight: 600;
  }
  .muted {
    margin: 0.125rem 0 0;
    max-width: 44rem;
    color: var(--color-text-secondary);
    opacity: 0.8;
    font-size: 0.875rem;
    line-height: 1.45;
  }
  .empty {
    margin: 0;
  }
  .note {
    margin: 0;
    padding: 0.625rem 0.75rem;
    border-radius: var(--radius-lg, 0.5rem);
    background: var(--color-bg-tertiary);
  }
  .hint {
    margin-top: -0.25rem;
    font-size: 0.8125rem;
  }
  .pill {
    padding: 0.125rem 0.625rem;
    border-radius: var(--radius-full, 9999px);
    background: var(--color-accent-subtle);
    color: var(--color-accent-light);
    font-size: 0.75rem;
    font-weight: 600;
  }

  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--spacing-2, 0.5rem);
    grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
  }
  .item {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    min-height: 2.75rem;
    padding: 0.5rem 0.75rem;
    border-radius: var(--radius-lg, 0.5rem);
    border: 1px solid var(--color-border);
    color: var(--color-text-primary);
    text-decoration: none;
  }
  .item:hover {
    border-color: var(--color-accent);
  }
  .item__mark {
    display: grid;
    place-items: center;
    width: 2rem;
    height: 2rem;
    flex-shrink: 0;
    border-radius: var(--radius-md, 0.375rem);
    background: var(--color-bg-tertiary);
    color: var(--color-text-primary);
    font-weight: 700;
  }
  .item__name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }
  .item__go {
    color: var(--color-text-muted);
  }

  .form {
    display: flex;
    flex-wrap: wrap;
    gap: var(--spacing-2, 0.5rem);
  }
  .input {
    flex: 1 1 16rem;
    min-height: 2.75rem;
    padding: 0 0.875rem;
    border-radius: var(--radius-lg, 0.5rem);
    border: 1px solid var(--color-border-light);
    background: var(--color-bg-primary);
    color: var(--color-text-primary);
    font: inherit;
  }
  .input:focus {
    outline: 2px solid var(--color-accent);
    outline-offset: 1px;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 2.75rem;
    padding: 0 1rem;
    border-radius: var(--radius-lg, 0.5rem);
    border: 1px solid var(--color-border-light);
    background: transparent;
    color: var(--color-text-primary);
    font: inherit;
    font-size: 0.875rem;
    font-weight: 600;
    cursor: pointer;
  }
  .btn:hover:not(:disabled) {
    border-color: var(--color-accent);
    background: var(--color-accent-subtle);
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .btn:focus-visible,
  .item:focus-visible {
    outline: 2px solid var(--color-accent-light);
    outline-offset: 2px;
  }
  .error {
    margin: 0;
    color: var(--color-error);
    font-size: 0.875rem;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
</style>
