<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  //
  // The short "Reported." / "Blocked." line, shown wherever the person is —
  // the card that asked for it has usually closed by then.
  import { fly } from 'svelte/transition';
  import { moderationNotice } from '$lib/stores/moderation';
</script>

{#if $moderationNotice}
  {#key $moderationNotice.id}
    <div
      class="mod-toast"
      class:error={$moderationNotice.error}
      role={$moderationNotice.error ? 'alert' : 'status'}
      aria-live="polite"
      transition:fly={{ y: 20, duration: 180 }}
    >
      {$moderationNotice.text}
      <button type="button" class="dismiss" aria-label="Dismiss" onclick={() => moderationNotice.set(null)}>×</button>
    </div>
  {/key}
{/if}

<style>
  .mod-toast {
    position: fixed;
    left: 50%;
    bottom: calc(1rem + env(safe-area-inset-bottom, 0px));
    transform: translateX(-50%);
    z-index: 9999;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    max-width: min(28rem, calc(100vw - 2rem));
    padding: 0.25rem 0.25rem 0.25rem 1rem;
    border-radius: 0.75rem;
    background: #064e3b;
    border: 1px solid #10b981;
    color: #d1fae5;
    font-size: 0.9rem;
    box-shadow: 0 10px 20px -8px rgba(0, 0, 0, 0.5);
  }
  .mod-toast.error {
    background: #451a03;
    border-color: #f59e0b;
    color: #fde68a;
  }
  .dismiss {
    min-width: 44px;
    min-height: 44px;
    background: none;
    border: none;
    color: inherit;
    font-size: 1.25rem;
    cursor: pointer;
  }
</style>
