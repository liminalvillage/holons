<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  //
  // The reports filed about content in this holon, for its ambassadors.
  // Listing, counting and answering are `@holons/core/moderation`'s; who may
  // answer is `may(standing, 'moderation')`. Anyone may open the panel — the
  // buttons grey out with core's `whyNot` sentence for everyone else (a
  // non-ambassador's answer would be recorded and ignored).
  import { getContext, onMount } from 'svelte';
  import { get } from 'svelte/store';
  import type { HoloSphere } from 'holosphere';
  import { listReports, openReportCount, resolveReport, type ReportAction, type ReportRecord } from '@holons/core/moderation';
  import { may, signerFromSecretKey, whyNot, writeAcceptance, type WriteStanding } from '@holons/core/holosphere';
  import { nameMap, resolvedName } from '$lib/stores/nameResolver';
  import { nostrPrivateKey } from '$lib/stores/nostr';
  import { homeHolonId } from '$lib/stores/homeHolonId';
  import { REASON_LABELS, STATUS_LABELS, T } from '$lib/moderationText';

  interface Props {
    holonId: string;
  }
  let { holonId }: Props = $props();

  const holosphere = getContext('holosphere') as HoloSphere;

  let reports = $state<ReportRecord[]>([]);
  let standing = $state<WriteStanding | null>(null);
  let showSettled = $state(false);
  let loading = $state(true);
  let busy = $state<string | null>(null);
  let error = $state('');
  let notice = $state('');

  const canAnswer = $derived(may(standing, 'moderation'));
  const why = $derived(canAnswer ? null : whyNot(standing, 'moderation'));
  const waiting = $derived(openReportCount(reports));

  async function load() {
    if (!holosphere || !holonId) return;
    error = '';
    try {
      const [list, st] = await Promise.all([
        listReports(holosphere, holonId, { includeSettled: showSettled }),
        writeAcceptance(holosphere, holonId).catch(() => null),
      ]);
      reports = list;
      standing = st;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
  });

  function toggleSettled() {
    showSettled = !showSettled;
    void load();
  }

  async function answer(r: ReportRecord, action: ReportAction) {
    if (action === 'remove' && !confirm(T.confirmRemove)) return;
    if (action === 'block' && !confirm(T.confirmRemoveBlock)) return;
    busy = r.id;
    error = '';
    notice = '';
    try {
      const sk = get(nostrPrivateKey);
      await resolveReport(holosphere, holonId, r, action, {
        by: get(homeHolonId) ?? holosphere.currentPubkey ?? undefined,
        signer: sk ? signerFromSecretKey(sk) : undefined,
        appName: (holosphere as unknown as { appname?: string }).appname,
      });
      notice = T.answered;
      await load();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = null;
    }
  }

  const who = (id: string | undefined, name: string | undefined) => name || (id ? resolvedName(id, $nameMap) : '—');

  function linkOf(r: ReportRecord): string | null {
    const h = encodeURIComponent(r.holon);
    if (r.lens === 'quests') return `/${h}/tasks?task=${encodeURIComponent(r.key)}`;
    if (r.lens === 'library') return `/${h}/library`;
    if (r.lens === 'announcements') return `/${h}/dashboard`;
    return null;
  }
</script>

<section class="card" aria-labelledby="reports-title">
  <div class="head">
    <div>
      <h2 id="reports-title">{T.reports}{waiting ? ` (${waiting})` : ''}</h2>
      <p class="muted">{T.reportsHint}</p>
    </div>
    <label class="toggle">
      <input type="checkbox" checked={showSettled} onchange={toggleSettled} />
      {T.showSettled}
    </label>
  </div>

  {#if why}<p class="why" role="note">{why}</p>{/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if notice}<p class="notice" role="status">{notice}</p>{/if}

  {#if loading}
    <p class="muted">Loading…</p>
  {:else if reports.length === 0}
    <p class="muted">{showSettled ? T.noReportsAtAll : T.noReports}</p>
  {:else}
    <ul class="reports">
      {#each reports as r (r.id)}
        {@const link = linkOf(r)}
        <li class:settled={r.status !== 'open'}>
          <div class="top">
            <span class="reason">{REASON_LABELS[r.reason]?.label ?? r.reason}</span>
            <span class="status">{STATUS_LABELS[r.status]}</span>
            <time class="muted" datetime={new Date(r.at).toISOString()}>{new Date(r.at).toLocaleString()}</time>
          </div>
          {#if r.title}
            <p class="title">
              {#if link}<a href={link}>“{r.title}”</a>{:else}“{r.title}”{/if}
            </p>
          {:else if link}
            <p class="title"><a href={link}>{T.open}</a></p>
          {/if}
          {#if r.note}<p class="note">{r.note}</p>{/if}
          <p class="muted">
            {T.reportedBy} {who(r.reporter, r.reporterName)}
            {#if r.author || r.authorName} · {T.author} {who(r.author, r.authorName)}{/if}
          </p>
          {#if r.status === 'open'}
            <div class="actions">
              <button type="button" class="ghost" disabled={!canAnswer || busy === r.id} title={why ?? undefined} onclick={() => answer(r, 'dismiss')}>
                {T.dismiss}
              </button>
              <button type="button" class="warn" disabled={!canAnswer || busy === r.id} title={why ?? undefined} onclick={() => answer(r, 'remove')}>
                {T.remove}
              </button>
              <button type="button" class="danger" disabled={!canAnswer || busy === r.id} title={why ?? undefined} onclick={() => answer(r, 'block')}>
                {T.removeAndBlock}
              </button>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .card { background: var(--color-bg-secondary); border: 1px solid var(--color-border); border-radius: var(--radius-xl, 0.75rem); padding: 1rem 1.1rem; color: var(--color-text-primary); }
  .head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem; align-items: start; }
  h2 { font-size: 1.1rem; font-weight: 600; margin: 0 0 0.25rem; }
  .muted { color: var(--color-text-secondary); opacity: 0.8; font-size: 0.875rem; margin: 0; }
  .toggle { display: flex; align-items: center; gap: 0.5rem; min-height: 44px; font-size: 0.875rem; cursor: pointer; }
  .toggle input { width: 1.1rem; height: 1.1rem; }
  .why { color: #fcd34d; font-size: 0.875rem; margin: 0.5rem 0; }
  .error { color: var(--color-error); }
  .notice { color: var(--color-success); }
  .reports { list-style: none; padding: 0; margin: 0.75rem 0 0; display: grid; gap: 0.75rem; }
  .reports li { border: 1px solid var(--color-border); border-radius: var(--radius-lg, 0.5rem); padding: 0.75rem; display: grid; gap: 0.375rem; }
  .reports li.settled { opacity: 0.7; }
  .top { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
  .reason { font-weight: 600; }
  .status { font-size: 0.75rem; padding: 0.125rem 0.5rem; border-radius: 999px; background: var(--color-bg-tertiary); }
  .title, .note { margin: 0; overflow-wrap: anywhere; }
  .title a { color: var(--color-accent-light); text-decoration: underline; }
  .note { font-size: 0.9rem; color: var(--color-text-secondary); white-space: pre-wrap; }
  .actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.25rem; }
  .actions button { min-height: 44px; padding: 0.5rem 0.875rem; border-radius: 0.5rem; font-size: 0.875rem; color: #fff; }
  .actions button:disabled { opacity: 0.45; cursor: not-allowed; }
  .ghost { background: transparent; border: 1px solid #4b5563; color: #e5e7eb; }
  .warn { background: #b45309; }
  .danger { background: #b91c1c; }
</style>
