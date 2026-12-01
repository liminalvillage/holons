<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  //
  // "Report this": a reason, an optional note, Send. Core files the report
  // in the holon the card lives in and hides the card from the reporter.
  import { REPORT_REASONS, REPORT_NOTE_MAX, type ItemRef, type ReportReason } from '@holons/core/moderation';
  import { notify, report } from '$lib/stores/moderation';
  import { REASON_LABELS, T } from '$lib/moderationText';
  import ModerationSheet from './ModerationSheet.svelte';

  interface Props {
    target: ItemRef;
    title?: string;
    author?: string | null;
    authorName?: string;
    reporterName?: string;
    onclose: () => void;
    /** Called once the report is sent (the card is now hidden). */
    onsent?: () => void;
  }
  let { target, title, author, authorName, reporterName, onclose, onsent }: Props = $props();

  let reason = $state<ReportReason | ''>('');
  let note = $state('');
  let sending = $state(false);
  let error = $state('');

  async function send() {
    if (!reason || sending) return;
    sending = true;
    error = '';
    try {
      await report({ target, reason, note, title, author, authorName }, reporterName);
      notify(T.reported);
      onsent?.();
      onclose();
    } catch {
      error = T.reportFailed;
    } finally {
      sending = false;
    }
  }
</script>

<ModerationSheet title={T.reportTitle} {onclose}>
  <p class="intro">{T.reportIntro}</p>
  {#if title}<p class="what">“{title}”</p>{/if}
  <fieldset class="reasons">
    <legend class="label">{T.reason}</legend>
    {#each REPORT_REASONS as r (r)}
      <label class="reason" class:chosen={reason === r}>
        <input type="radio" name="report-reason" value={r} bind:group={reason} />
        <span>
          <span class="reason-label">{REASON_LABELS[r].label}</span>
          <span class="reason-hint">{REASON_LABELS[r].hint}</span>
        </span>
      </label>
    {/each}
  </fieldset>
  <label class="label" for="report-note">{T.note}</label>
  <textarea id="report-note" rows="3" maxlength={REPORT_NOTE_MAX} placeholder={T.notePlaceholder} bind:value={note}></textarea>
  {#if error}<p class="error" role="alert">{error}</p>{/if}

  {#snippet footer()}
    <button type="button" class="btn btn--secondary" onclick={onclose}>{T.cancel}</button>
    <button type="button" class="btn btn--danger" disabled={!reason || sending} onclick={send}>
      {sending ? T.sending : T.send}
    </button>
  {/snippet}
</ModerationSheet>

<style>
  .intro {
    font-size: 0.875rem;
    color: var(--color-text-secondary, #d1d5db);
    margin: 0 0 0.5rem;
  }
  .what {
    font-size: 0.875rem;
    color: var(--color-text-primary, #fff);
    margin: 0 0 0.75rem;
    overflow-wrap: anywhere;
  }
  .reasons {
    border: 0;
    padding: 0;
    margin: 0 0 0.75rem;
    display: grid;
    gap: 0.375rem;
  }
  .label {
    display: block;
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--color-text-secondary, #d1d5db);
    margin-bottom: 0.375rem;
  }
  .reason {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    min-height: 44px;
    padding: 0.375rem 0.75rem;
    border: 1px solid var(--color-border, #374151);
    border-radius: 0.5rem;
    cursor: pointer;
  }
  .reason.chosen {
    border-color: var(--color-accent-light, #6366f1);
    background: var(--color-accent-subtle, rgba(79, 70, 229, 0.1));
  }
  .reason input {
    width: 1.1rem;
    height: 1.1rem;
    flex-shrink: 0;
  }
  .reason-label {
    display: block;
    font-size: 0.9rem;
  }
  .reason-hint {
    display: block;
    font-size: 0.75rem;
    color: var(--color-text-muted, #9ca3af);
  }
  textarea {
    width: 100%;
    background: var(--color-bg-primary, #111827);
    border: 1px solid var(--color-border, #374151);
    border-radius: 0.5rem;
    padding: 0.5rem;
    color: inherit;
    font-size: 0.9rem;
    resize: vertical;
  }
  .error {
    color: #fca5a5;
    font-size: 0.85rem;
    margin: 0.5rem 0 0;
  }
</style>
