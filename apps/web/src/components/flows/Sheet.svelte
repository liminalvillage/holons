<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // A bottom sheet: the kiosk's "bring it forward" card, done the way a phone
  // does it. On a narrow screen it slides up from the bottom edge and takes the
  // width; on a wide one it is a centred card. Closes on backdrop tap, the ✕,
  // or Escape. Rendered on <body> so no transformed ancestor can clip it.
  //
  // Dismisses on CLICK, not pointerdown: closing on pointerdown unmounts the
  // backdrop before the paired click lands, which then hits whatever is now
  // under the finger.
  import { createEventDispatcher, onDestroy } from "svelte";

  export let title = "";
  /** Accessible name when the sheet has no visible title. */
  export let label = "";

  const dispatch = createEventDispatcher<{ close: void }>();

  function close() {
    dispatch("close");
  }

  let downOnBackdrop = false;
  function onBackdropDown() {
    downOnBackdrop = true;
  }
  function onBackdropClick() {
    if (downOnBackdrop) close();
    downOnBackdrop = false;
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    }
  }

  function portal(node: HTMLElement) {
    document.body.appendChild(node);
    return {
      destroy() {
        if (node.parentNode === document.body) document.body.removeChild(node);
      },
    };
  }

  // Lock the page behind the sheet so a scroll inside it stays inside it.
  let prev: string | null = null;
  if (typeof document !== "undefined") {
    prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  onDestroy(() => {
    if (typeof document !== "undefined" && prev !== null) {
      document.body.style.overflow = prev;
    }
  });
</script>

<svelte:window on:keydown={onKey} />

<!-- Escape is handled on the window above; the backdrop itself is not a
     focus stop. -->
<!-- svelte-ignore a11y_no_static_element_interactions a11y_click_events_have_key_events -->
<div
  class="backdrop"
  use:portal
  on:pointerdown|self={onBackdropDown}
  on:click|self={onBackdropClick}
>
  <div
    class="sheet"
    role="dialog"
    aria-modal="true"
    aria-label={title || label || undefined}
  >
    <div class="grip" aria-hidden="true"></div>
    <button type="button" class="x" on:click={close} aria-label="Close">✕</button>
    {#if title}
      <h3 class="title">{title}</h3>
    {/if}
    <div class="body">
      <slot />
    </div>
    {#if $$slots.actions}
      <div class="actions">
        <slot name="actions" />
      </div>
    {/if}
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    background: rgba(2, 6, 23, 0.55);
    backdrop-filter: blur(3px);
    -webkit-backdrop-filter: blur(3px);
    animation: sheet-fade 0.18s ease both;
  }

  .sheet {
    position: relative;
    width: 100%;
    max-height: 88dvh;
    display: flex;
    flex-direction: column;
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-bottom: none;
    border-radius: var(--radius-2xl, 1rem) var(--radius-2xl, 1rem) 0 0;
    box-shadow: 0 -20px 60px rgba(0, 0, 0, 0.45);
    padding: 0.5rem 1.1rem calc(1rem + env(safe-area-inset-bottom));
    animation: sheet-rise 0.26s cubic-bezier(0.2, 0.9, 0.3, 1.1) both;
  }

  .grip {
    width: 2.6rem;
    height: 0.3rem;
    margin: 0.2rem auto 0.7rem;
    border-radius: 999px;
    background: var(--color-border-light);
  }

  .x {
    position: absolute;
    top: 0.75rem;
    right: 0.75rem;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 1rem;
    color: var(--color-text-secondary);
    background: var(--color-bg-tertiary);
  }

  .x:hover {
    color: var(--color-text-primary);
  }

  .x:active {
    transform: scale(0.92);
  }

  .title {
    margin: 0 3rem 0.6rem 0;
    font-size: 1.1rem;
    font-weight: 600;
    color: var(--color-text-primary);
  }

  .body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior: contain;
  }

  .actions {
    display: flex;
    gap: 0.6rem;
    padding-top: 0.9rem;
  }

  /* Footer buttons use the dashboard's button shape (not kiosk pills), so a
     sheet's Save/Cancel look like every other Save/Cancel. */
  .actions :global(button) {
    flex: 1 1 0;
    min-height: 2.75rem;
    border-radius: var(--radius-lg, 0.5rem);
    border: 1px solid transparent;
    font-weight: 600;
    font-size: 0.9rem;
    touch-action: manipulation;
  }

  .actions :global(.primary) {
    background: var(--color-accent);
    color: #fff;
  }

  .actions :global(.primary:hover:not(:disabled)) {
    background: var(--color-accent-hover);
  }

  .actions :global(button:disabled) {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .actions :global(.ghost) {
    background: transparent;
    border-color: var(--color-border-light);
    color: var(--color-text-primary);
  }

  .actions :global(.ghost:hover:not(:disabled)) {
    background: var(--color-bg-tertiary);
  }

  .actions :global(.danger) {
    background: transparent;
    border-color: var(--color-error);
    color: var(--color-error);
  }

  /* Placeholders read as hints, not as typed values; no spinners on numbers. */
  .body :global(::placeholder) {
    color: var(--color-text-muted);
    opacity: 1;
  }

  .body :global(input[type="number"]) {
    -moz-appearance: textfield;
    appearance: textfield;
  }

  .body :global(input[type="number"]::-webkit-inner-spin-button),
  .body :global(input[type="number"]::-webkit-outer-spin-button) {
    -webkit-appearance: none;
    margin: 0;
  }

  @media (min-width: 640px) {
    .backdrop {
      align-items: center;
      padding: 1.4rem;
    }
    .sheet {
      width: min(30rem, 100%);
      max-height: 86dvh;
      border-radius: var(--radius-2xl, 1rem);
      border-bottom: 1px solid var(--color-border);
      padding-bottom: 1.1rem;
      animation: sheet-pop 0.24s cubic-bezier(0.2, 0.9, 0.3, 1.15) both;
    }
    .grip {
      display: none;
    }
    .title {
      margin-top: 0.7rem;
    }
  }

  @keyframes sheet-fade {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }

  @keyframes sheet-rise {
    from {
      transform: translateY(40px);
      opacity: 0.6;
    }
    to {
      transform: translateY(0);
      opacity: 1;
    }
  }

  @keyframes sheet-pop {
    from {
      transform: scale(0.9) translateY(14px);
      opacity: 0;
    }
    to {
      transform: scale(1) translateY(0);
      opacity: 1;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .backdrop,
    .sheet {
      animation: sheet-fade 0.15s ease both;
    }
  }
</style>
