<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  //
  // "Report" and "Block person" for a card (pass `record`) or a person (pass
  // `person`). Report is never offered on your own card, Block never on
  // yourself. Both act through $lib/stores/moderation (core underneath) and
  // call `ondone` once the card or person has left the viewer's views, so
  // the modal hosting this can close.
  import { authorsOf } from '@holons/core/moderation';
  import { nameMap, resolvedName } from '$lib/stores/nameResolver';
  import { addressOf, block, canModerate, isMe, isMine, myIds, notify } from '$lib/stores/moderation';
  import { T } from '$lib/moderationText';
  import ModerationSheet from './ModerationSheet.svelte';
  import ReportDialog from './ReportDialog.svelte';

  interface Props {
    /** The card, as displayed (a partner's copy is reported to its source). */
    record?: unknown;
    /** The card's key in its lens, when the record carries no `id`. */
    itemKey?: string;
    /** The holon the card is shown in, and its lens. */
    holon?: string;
    lens?: string;
    /** A person, for profile views (only Block is offered). */
    person?: string | null;
    personName?: string;
    /** After a report was sent or a block made. */
    ondone?: () => void;
    /** Smaller, quieter buttons for tight footers. */
    compact?: boolean;
  }
  let { record, itemKey, holon = '', lens = 'quests', person, personName, ondone, compact = false }: Props = $props();

  type Named = { firstName?: string; lastName?: string; first_name?: string; last_name?: string; username?: string };

  function nameFromRecord(r: unknown, id: string): string | undefined {
    const rec = (r ?? {}) as Record<string, unknown>;
    for (const f of ['initiator', 'createdBy', 'user', 'from', 'author', 'owner', 'creator']) {
      const v = rec[f] as (Named & { id?: unknown }) | undefined;
      if (v && typeof v === 'object' && String(v.id ?? '').toLowerCase() === id) {
        const full = [v.firstName ?? v.first_name, v.lastName ?? v.last_name].filter(Boolean).join(' ').trim();
        if (full || v.username) return full || v.username;
      }
    }
    return undefined;
  }

  const ref = $derived(record ? addressOf(record, itemKey, holon, lens) : null);
  const author = $derived(person ? String(person).toLowerCase() : (authorsOf(record)[0] ?? null));
  const authorName = $derived(
    personName || (author ? (nameFromRecord(record, author) ?? resolvedName(author, $nameMap)) : ''),
  );
  const cardTitle = $derived.by(() => {
    const r = (record ?? {}) as { title?: unknown; name?: unknown; message?: unknown; text?: unknown; content?: unknown };
    const t = r.title ?? r.name ?? r.message ?? r.text ?? r.content;
    return typeof t === 'string' ? t : undefined;
  });
  const myName = $derived.by(() => {
    for (const id of $myIds) {
      const n = resolvedName(id, $nameMap);
      if (n) return n;
    }
    return undefined;
  });

  const showReport = $derived(!!ref && !person && !isMine(record, $myIds));
  const showBlock = $derived(!!author && !isMe(author, $myIds));

  let reporting = $state(false);
  let confirmingBlock = $state(false);
  let blocking = $state(false);

  async function doBlock() {
    if (!author || blocking) return;
    blocking = true;
    const name = authorName || author;
    const done = block(author, { name: authorName || undefined });
    confirmingBlock = false;
    notify(T.blocked(name));
    ondone?.();
    try {
      await done;
    } catch {
      notify(T.blockFailed, true);
    } finally {
      blocking = false;
    }
  }
</script>

{#if showReport || showBlock}
  <div class="mod-actions" class:compact>
    {#if showReport}
      <button
        type="button"
        class="mod-btn"
        disabled={!$canModerate}
        title={$canModerate ? undefined : T.signInFirst}
        onclick={() => (reporting = true)}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path d="M4 22V4m0 0h12l-2 4 2 4H4" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        {T.report}
      </button>
    {/if}
    {#if showBlock}
      <button
        type="button"
        class="mod-btn"
        disabled={!$canModerate}
        title={$canModerate ? undefined : T.signInFirst}
        onclick={() => (confirmingBlock = true)}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <circle cx="12" cy="12" r="9" /><path d="M5.6 5.6l12.8 12.8" stroke-linecap="round" />
        </svg>
        {T.block}
      </button>
    {/if}
  </div>
{/if}

{#if reporting && ref}
  <ReportDialog
    target={ref}
    title={cardTitle}
    {author}
    authorName={authorName || undefined}
    reporterName={myName}
    onclose={() => (reporting = false)}
    onsent={() => ondone?.()}
  />
{/if}

{#if confirmingBlock}
  <ModerationSheet title={T.blockTitle(authorName || author || '')} onclose={() => (confirmingBlock = false)}>
    <p class="body">{T.blockBody}</p>
    {#snippet footer()}
      <button type="button" class="btn btn--secondary" onclick={() => (confirmingBlock = false)}>{T.cancel}</button>
      <button type="button" class="btn btn--danger" disabled={blocking} onclick={doBlock}>{T.blockConfirm}</button>
    {/snippet}
  </ModerationSheet>
{/if}

<style>
  .mod-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  .mod-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    min-height: 44px;
    padding: 0.5rem 0.75rem;
    border-radius: 0.5rem;
    border: 1px solid var(--color-border-light, #4b5563);
    background: transparent;
    color: var(--color-text-secondary, #d1d5db);
    font-size: 0.85rem;
    cursor: pointer;
  }
  .mod-btn:hover:not(:disabled) {
    background: var(--color-bg-tertiary, #374151);
    color: var(--color-text-primary, #fff);
  }
  .mod-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .compact .mod-btn {
    font-size: 0.8rem;
    padding: 0.375rem 0.625rem;
  }
  .body {
    font-size: 0.9rem;
    color: var(--color-text-secondary, #d1d5db);
    margin: 0;
  }
</style>
