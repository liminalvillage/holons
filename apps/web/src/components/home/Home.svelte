<script lang="ts">
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // The space's front door — where everyone lands after signing in. It says
  // where you are, what to do first ("Get started", ticked off by what is
  // already true of the space) and what every module is for. Personal spaces
  // lead with founding an organization, which used to hide under Admin.
  import { getContext } from "svelte";
  import { goto } from "$app/navigation";
  import type { HoloSphere } from "holosphere";
  import { createOrganization, listInvites, listOrgMembers, organizationPath, readOrganization, type Organization } from "@holons/core/org";
  import { myHolons, rememberHolon, type RememberedHolon } from "@holons/core/holons";
  import { isEventQuest, isTaskQuest } from "@holons/core/tasks";
  import { data } from "../../dashboard/sidebar/data";
  import { navItems, routeEnabled, vocab } from "$lib/stores/edition";
  import { nameMap, resolveName, resolvedName } from "$lib/stores/nameResolver";
  import { homeHolonId } from "$lib/stores/homeHolonId";
  import { nostrPublicKey } from "$lib/stores/nostr";
  import { readPurpose } from "$lib/dna/purpose";
  import { groupNav } from "$lib/home/modules";
  import { gettingStartedSteps, progress, type StartFacts } from "$lib/home/gettingStarted";
  import Divisions from "../org/Divisions.svelte";

  interface Props {
    holonId: string;
  }
  let { holonId }: Props = $props();

  const holosphere = getContext("holosphere") as HoloSphere;
  const nav = navItems(data);

  let loading = $state(true);
  let facts = $state<StartFacts | null>(null);
  let purpose = $state("");
  let orgName = $state("");
  // The organizations above this one when it is a division, top down.
  let parents = $state<Organization[]>([]);
  let spaces = $state<RememberedHolon[]>([]);

  let newOrgName = $state("");
  let creating = $state(false);
  let createError = $state("");

  const isPersonal = $derived(holonId === $homeHolonId || holonId === $nostrPublicKey);
  const name = $derived(orgName || resolvedName(holonId, $nameMap));
  const steps = $derived(facts ? gettingStartedSteps(facts) : []);
  const status = $derived(progress(steps));
  // Founding the organization has its own card above; the list holds the rest.
  const listed = $derived(steps.filter((s) => s.id !== "org"));
  const groups = $derived(groupNav($nav));
  const otherSpaces = $derived(spaces.filter((s) => s.id !== holonId));

  const href = (link: string) => `/${holonId}${link}`;
  const list = (raw: unknown): any[] =>
    Array.isArray(raw) ? raw : raw && typeof raw === "object" ? Object.values(raw) : [];

  async function load(id: string) {
    loading = true;
    resolveName(id);
    const me = $nostrPublicKey;
    const [org, quests, about, mine] = await Promise.all([
      readOrganization(holosphere, id).catch(() => null),
      holosphere.getAll(id, "quests").then(list).catch(() => []),
      readPurpose(holosphere, id),
      me ? myHolons(holosphere, me).catch(() => []) : Promise.resolve([]),
    ]);
    const [members, invites, above] = org
      ? await Promise.all([
          listOrgMembers(holosphere, id).catch(() => []),
          listInvites(holosphere, id).catch(() => []),
          organizationPath(holosphere, id).catch(() => []),
        ])
      : [[], [], []];
    if (id !== holonId) return; // switched spaces while loading
    const live = quests.filter((q) => q && !q._deleted);
    orgName = org?.name ?? "";
    parents = above;
    purpose = about;
    spaces = mine;
    facts = {
      isOrg: !!org,
      isPersonal: id === $homeHolonId || id === me,
      members: members.length,
      invites: invites.length,
      tasks: live.filter(isTaskQuest).length,
      events: live.filter(isEventQuest).length,
      hasPurpose: !!about.trim(),
      purposeEditable: $routeEnabled("dna"),
    };
    loading = false;
  }

  $effect(() => {
    if (holonId && holosphere) load(holonId);
  });

  async function found(e: SubmitEvent) {
    e.preventDefault();
    if (!newOrgName.trim() || creating) return;
    creating = true;
    createError = "";
    try {
      const org = await createOrganization(holosphere, { name: newOrgName });
      // Keep it in the person's list so the space switcher finds it again.
      const me = $nostrPublicKey;
      if (me) await rememberHolon(holosphere, me, { id: org.id, name: org.name }).catch(() => {});
      await goto(`/${org.id}`);
    } catch (err) {
      createError = err instanceof Error ? err.message : String(err);
    } finally {
      creating = false;
    }
  }
</script>

<div class="home">
  <header class="hero">
    {#if parents.length}
      <nav class="crumbs" aria-label="Organization structure">
        <ol>
          {#each parents as p (p.id)}
            <li><a href={`/${p.id}`}>{p.name}</a><span class="crumbs__sep" aria-hidden="true">/</span></li>
          {/each}
          <li aria-current="page">{name}</li>
        </ol>
      </nav>
    {/if}
    <p class="eyebrow">
      {isPersonal && !facts?.isOrg
        ? "Your personal space"
        : parents.length
          ? `Division of ${parents[parents.length - 1].name}`
          : facts?.isOrg
            ? "Organization"
            : "Shared space"}
    </p>
    <h1>{isPersonal && !facts?.isOrg ? "Welcome to Holons" : name}</h1>
    {#if purpose}
      <p class="lede">{purpose}</p>
    {:else if isPersonal && !facts?.isOrg}
      <p class="lede">
        Holons is where your team plans work, shares the calendar and keeps track of money and
        supplies. Start by creating an organization, or open one you already belong to.
      </p>
    {:else}
      <p class="lede">Everything this team shares lives here. Pick up where you left off, or start below.</p>
    {/if}
  </header>

  {#if isPersonal && facts && !facts.isOrg}
    <section class="card create" aria-labelledby="create-title">
      <div>
        <h2 id="create-title">Create your organization</h2>
        <p class="muted">You will be its first steward. Invite your colleagues once it exists.</p>
      </div>
      <form class="create__form" onsubmit={found}>
        <label class="sr-only" for="org-name">Organization name</label>
        <input id="org-name" class="input" placeholder="Organization name" bind:value={newOrgName} autocomplete="organization" />
        <button class="btn btn--primary" type="submit" disabled={!newOrgName.trim() || creating}>
          {creating ? "Creating…" : "Create organization"}
        </button>
      </form>
      {#if createError}<p class="error" role="alert">{createError}</p>{/if}
    </section>

    {#if otherSpaces.length}
      <section class="card" aria-labelledby="spaces-title">
        <h2 id="spaces-title">Your organizations</h2>
        <ul class="spaces">
          {#each otherSpaces as s (s.id)}
            <li>
              <a class="space" href={`/${s.id}`}>
                <span class="space__mark" aria-hidden="true">{(s.name || resolvedName(s.id, $nameMap)).slice(0, 1).toUpperCase()}</span>
                <span class="space__name">{s.name || resolvedName(s.id, $nameMap)}</span>
                <span class="space__go" aria-hidden="true">→</span>
              </a>
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  {/if}

  {#if loading}
    <section class="card skeleton" aria-busy="true" aria-label="Loading"></section>
  {:else if steps.length && !status.complete}
    <section class="card" aria-labelledby="start-title">
      <div class="start__head">
        <h2 id="start-title">Get started</h2>
        <span class="pill">{status.done} of {status.total} done</span>
      </div>
      <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax={status.total} aria-valuenow={status.done}>
        <span style:width={`${(status.done / status.total) * 100}%`}></span>
      </div>
      <ol class="steps">
        {#each listed as step, i (step.id)}
            <li class="step" class:step--done={step.done}>
              <span class="step__mark" aria-hidden="true">{step.done ? "✓" : i + 1}</span>
              <div class="step__body">
                <p class="step__title">{step.title}{#if step.done}<span class="sr-only"> (done)</span>{/if}</p>
                <p class="muted">{step.detail}</p>
              </div>
              {#if !step.done && step.href}
                <a class="btn btn--ghost" href={href(step.href)}>{step.action}</a>
              {/if}
            </li>
        {/each}
      </ol>
    </section>
  {/if}

  {#if facts?.isOrg && !loading}
    <Divisions holonId={holonId} orgName={name} />
  {/if}

  <section aria-labelledby="modules-title">
    <h2 id="modules-title" class="section-title">Everything in this space</h2>
    {#each groups as group (group.id)}
      <h3 class="group-title">{group.title}</h3>
      <ul class="modules">
        {#each group.items as item (item.link)}
          <li>
            <a class="module" href={href(item.link)}>
              <span class="module__icon" aria-hidden="true"><item.icon /></span>
              <span class="module__text">
                <span class="module__title">{item.title}</span>
                {#if item.blurb}<span class="muted">{$vocab(item.blurb)}</span>{/if}
              </span>
            </a>
          </li>
        {/each}
      </ul>
    {/each}
  </section>
</div>

<style>
  .home {
    max-width: 64rem;
    margin: 0 auto;
    padding: var(--spacing-4, 1rem) var(--spacing-2, 0.5rem) var(--spacing-8, 2rem);
    display: flex;
    flex-direction: column;
    gap: var(--spacing-6, 1.5rem);
    color: var(--color-text-primary);
  }

  .hero {
    padding: var(--spacing-2, 0.5rem) 0;
  }
  .crumbs ol {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem;
    margin: 0 0 0.5rem;
    padding: 0;
    list-style: none;
    font-size: 0.875rem;
    color: var(--color-text-secondary);
  }
  .crumbs li {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
  }
  .crumbs a {
    display: inline-flex;
    align-items: center;
    min-height: 2.75rem;
    color: var(--color-text-secondary);
    text-decoration: underline;
    text-underline-offset: 0.2em;
  }
  .crumbs a:hover {
    color: var(--color-text-primary);
  }
  .crumbs a:focus-visible {
    outline: 2px solid var(--color-accent-light);
    outline-offset: 2px;
  }
  .crumbs__sep {
    color: var(--color-text-muted);
  }
  .crumbs [aria-current="page"] {
    color: var(--color-text-primary);
    font-weight: 500;
  }
  .eyebrow {
    margin: 0 0 0.25rem;
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--color-accent-light);
  }
  h1 {
    margin: 0;
    font-size: clamp(1.5rem, 3vw, 2rem);
    font-weight: 700;
    line-height: 1.2;
  }
  .lede {
    margin: 0.5rem 0 0;
    max-width: 44rem;
    color: var(--color-text-secondary);
    line-height: 1.55;
  }

  h2 {
    margin: 0;
    font-size: 1.0625rem;
    font-weight: 600;
  }
  .muted {
    margin: 0.125rem 0 0;
    color: var(--color-text-secondary);
    opacity: 0.8;
    font-size: 0.875rem;
    line-height: 1.45;
  }

  .card {
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-xl, 0.75rem);
    padding: var(--spacing-5, 1.25rem);
  }
  .skeleton {
    min-height: 9rem;
    opacity: 0.5;
  }

  .create {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-4, 1rem);
    border-color: var(--color-accent);
    background: linear-gradient(135deg, var(--color-accent-subtle), transparent 70%), var(--color-bg-secondary);
  }
  .create__form {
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
  .error {
    margin: 0;
    color: var(--color-error);
    font-size: 0.875rem;
  }

  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 2.75rem;
    padding: 0 1rem;
    border-radius: var(--radius-lg, 0.5rem);
    font-size: 0.875rem;
    font-weight: 600;
    white-space: nowrap;
    text-decoration: none;
    cursor: pointer;
    border: 1px solid transparent;
    transition: background-color 150ms ease, border-color 150ms ease;
  }
  .btn--primary {
    background: var(--color-accent);
    color: #fff;
  }
  .btn--primary:hover:not(:disabled) {
    background: var(--color-accent-hover);
  }
  .btn--primary:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .btn--ghost {
    min-height: 2.25rem;
    border-color: var(--color-border-light);
    color: var(--color-text-primary);
    background: transparent;
  }
  .btn--ghost:hover {
    border-color: var(--color-accent);
    background: var(--color-accent-subtle);
  }
  .btn:focus-visible,
  .module:focus-visible,
  .space:focus-visible {
    outline: 2px solid var(--color-accent-light);
    outline-offset: 2px;
  }

  .spaces {
    list-style: none;
    margin: var(--spacing-3, 0.75rem) 0 0;
    padding: 0;
    display: grid;
    gap: var(--spacing-2, 0.5rem);
    grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
  }
  .space {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.625rem 0.75rem;
    border-radius: var(--radius-lg, 0.5rem);
    border: 1px solid var(--color-border);
    color: var(--color-text-primary);
    text-decoration: none;
  }
  .space:hover {
    border-color: var(--color-accent);
  }
  .space__mark {
    display: grid;
    place-items: center;
    width: 2rem;
    height: 2rem;
    flex-shrink: 0;
    border-radius: var(--radius-md, 0.375rem);
    background: var(--color-accent);
    color: #fff;
    font-weight: 700;
  }
  .space__name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }
  .space__go {
    color: var(--color-text-muted);
  }

  .start__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
  }
  .pill {
    padding: 0.125rem 0.625rem;
    border-radius: var(--radius-full, 9999px);
    background: var(--color-accent-subtle);
    color: var(--color-accent-light);
    font-size: 0.75rem;
    font-weight: 600;
  }
  .bar {
    height: 4px;
    margin: var(--spacing-3, 0.75rem) 0 var(--spacing-2, 0.5rem);
    border-radius: 9999px;
    background: var(--color-bg-tertiary);
    overflow: hidden;
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--color-accent);
    transition: width 300ms ease;
  }
  .steps {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .step {
    display: flex;
    align-items: center;
    gap: var(--spacing-3, 0.75rem);
    padding: var(--spacing-3, 0.75rem) 0;
    border-top: 1px solid var(--color-border);
  }
  .step:first-child {
    border-top: none;
  }
  .step__mark {
    display: grid;
    place-items: center;
    width: 1.75rem;
    height: 1.75rem;
    flex-shrink: 0;
    border-radius: 9999px;
    border: 1px solid var(--color-border-light);
    color: var(--color-text-secondary);
    font-size: 0.8125rem;
    font-weight: 600;
  }
  .step--done .step__mark {
    border-color: var(--color-success);
    background: var(--color-success-bg);
    color: var(--color-success);
  }
  .step__body {
    flex: 1;
    min-width: 0;
  }
  .step__title {
    margin: 0;
    font-weight: 600;
  }
  .step--done .step__title {
    color: var(--color-text-secondary);
    text-decoration: line-through;
    text-decoration-color: var(--color-text-muted);
  }

  .section-title {
    margin-bottom: var(--spacing-1, 0.25rem);
  }
  .group-title {
    margin: var(--spacing-4, 1rem) 0 var(--spacing-2, 0.5rem);
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--color-text-muted);
  }
  .modules {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--spacing-2, 0.5rem);
    grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
  }
  .module {
    display: flex;
    align-items: flex-start;
    gap: 0.75rem;
    height: 100%;
    padding: 0.875rem;
    border-radius: var(--radius-lg, 0.5rem);
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    color: var(--color-text-primary);
    text-decoration: none;
    transition: border-color 150ms ease, background-color 150ms ease;
  }
  .module:hover {
    border-color: var(--color-accent);
    background: var(--color-bg-tertiary);
  }
  .module__icon {
    display: grid;
    place-items: center;
    width: 2.25rem;
    height: 2.25rem;
    flex-shrink: 0;
    border-radius: var(--radius-md, 0.375rem);
    background: var(--color-accent-subtle);
    color: var(--color-accent-light);
  }
  /* The nav icons are Font Awesome glyphs with their own gray text class:
     take the tile's colour and size instead. */
  .module__icon :global(i),
  .module__icon :global(svg) {
    color: inherit !important;
    font-size: 1rem !important;
    width: 1.125rem;
    height: 1.125rem;
    display: grid;
    place-items: center;
  }
  .module__text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .module__title {
    font-weight: 600;
    font-size: 0.9375rem;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }

  @media (min-width: 768px) {
    .home {
      padding-top: var(--spacing-6, 1.5rem);
    }
  }
  @media (max-width: 640px) {
    .step {
      flex-wrap: wrap;
    }
    .step__body {
      flex: 1 1 calc(100% - 2.5rem);
    }
    .step .btn {
      margin-left: 2.5rem;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bar span,
    .module,
    .btn {
      transition: none;
    }
  }
</style>
