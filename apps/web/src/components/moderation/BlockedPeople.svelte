<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  //
  // The signed-in person's "Blocked people" list, with Unblock.
  import { nameMap, resolvedName } from '$lib/stores/nameResolver';
  import { blockedList, canModerate, notify, unblock } from '$lib/stores/moderation';
  import { T } from '$lib/moderationText';

  let busy = $state<string | null>(null);

  async function undo(person: string, name: string) {
    busy = person;
    try {
      await unblock(person);
      notify(T.unblocked(name));
    } catch {
      notify(T.blockFailed, true);
    } finally {
      busy = null;
    }
  }
</script>

<p class="hint">{T.blockedHint}</p>
{#if !$canModerate}
  <p class="empty">{T.signInFirst}</p>
{:else if $blockedList.length === 0}
  <p class="empty">{T.noneBlocked}</p>
{:else}
  <ul class="blocked">
    {#each $blockedList as b (b.id)}
      {@const name = b.name || resolvedName(b.person, $nameMap)}
      <li>
        <span class="who">
          <span class="name">{name}</span>
          <span class="when">{new Date(b.at).toLocaleDateString()}</span>
        </span>
        <button type="button" class="btn btn--outline" disabled={busy === b.person} onclick={() => undo(b.person, name)}>
          {T.unblock}
        </button>
      </li>
    {/each}
  </ul>
{/if}

<style>
  .hint,
  .empty {
    font-size: 0.85rem;
    color: var(--color-text-muted, #9ca3af);
    margin: 0 0 0.5rem;
  }
  .blocked {
    display: grid;
    gap: 0.375rem;
    list-style: none;
    padding: 0;
    margin: 0;
  }
  .blocked li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.25rem 0;
    border-bottom: 1px solid var(--color-border, #374151);
  }
  .who {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .when {
    font-size: 0.75rem;
    color: var(--color-text-muted, #9ca3af);
  }
  .blocked button {
    min-height: 44px;
    flex-shrink: 0;
  }
</style>
