<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  //
  // A small dialog for the report and block questions. Portalled to <body>
  // and stacked above the card modals (z 50) it opens from.
  import type { Snippet } from 'svelte';
  import { fade } from 'svelte/transition';

  interface Props {
    title: string;
    onclose: () => void;
    children: Snippet;
    footer?: Snippet;
  }
  let { title, onclose, children, footer }: Props = $props();

  const titleId = `mod-sheet-${Math.random().toString(36).slice(2, 8)}`;

  function portal(node: HTMLElement) {
    document.body.appendChild(node);
    const first = node.querySelector<HTMLElement>('input, button, textarea');
    first?.focus();
    return {
      destroy() {
        if (node.parentNode === document.body) document.body.removeChild(node);
      },
    };
  }

  function onkey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onclose();
    }
  }
</script>

<div
  class="mod-backdrop"
  use:portal
  transition:fade={{ duration: 120 }}
  role="presentation"
  onclick={(e) => e.target === e.currentTarget && onclose()}
  onkeydown={onkey}
>
  <div class="mod-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}>
    <h2 id={titleId} class="mod-title">{title}</h2>
    <div class="mod-body">{@render children()}</div>
    {#if footer}<div class="mod-footer">{@render footer()}</div>{/if}
  </div>
</div>

<style>
  .mod-backdrop {
    position: fixed;
    inset: 0;
    z-index: 80;
    background: rgba(0, 0, 0, 0.65);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1rem;
  }
  .mod-sheet {
    width: 100%;
    max-width: 26rem;
    max-height: calc(100vh - 2rem);
    overflow-y: auto;
    background: var(--color-bg-secondary, #1f2937);
    border: 1px solid var(--color-bg-tertiary, #374151);
    border-radius: 0.75rem;
    box-shadow: 0 20px 40px -10px rgba(0, 0, 0, 0.5);
    padding: 1rem;
    color: var(--color-text-primary, #fff);
  }
  .mod-title {
    font-size: 1.05rem;
    font-weight: 600;
    margin: 0 0 0.75rem;
  }
  .mod-footer {
    display: flex;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin-top: 1rem;
  }
  .mod-footer :global(button) {
    min-height: 44px;
  }
</style>
