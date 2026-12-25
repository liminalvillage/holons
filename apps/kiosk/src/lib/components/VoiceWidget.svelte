<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // What stands above the talk button: the panel of proposals, or, once it is
  // folded, a pill that brings it back; and the box for a typed request. The
  // buttons themselves live in each view's fab row (VoiceButtons).
  import { onMount } from "svelte";
  import { holonId } from "$lib/stores";
  import { t } from "$lib/i18n";
  import VoiceDrawer from "$lib/components/VoiceDrawer.svelte";
  import {
    initVoice,
    available,
    typeOpen,
    sendTyped,
  } from "$lib/voice/controller";
  import { panelOpen, waiting } from "$lib/voice/plan";

  let typed = "";

  function submitTyped() {
    if (sendTyped(typed)) typed = "";
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submitTyped();
    } else if (e.key === "Escape") {
      e.stopPropagation();
      typeOpen.set(false);
    }
  }

  const focus = (node: HTMLElement) => node.focus();

  onMount(initVoice);
</script>

{#if $available && $holonId}
  <div class="voice-overlay">
    {#if $panelOpen}
      <VoiceDrawer />
    {:else if $waiting}
      <button class="review" on:click={() => panelOpen.set(true)}>
        {$t("voice.plan.review", { n: $waiting })}
      </button>
    {/if}
    {#if $typeOpen}
      <div class="typepanel">
        <textarea
          bind:value={typed}
          use:focus
          rows="2"
          placeholder={$t("voice.typePlaceholder")}
          aria-label={$t("voice.typeAria")}
          enterkeyhint="send"
          on:keydown={onKey}
        ></textarea>
        <div class="typeactions">
          <button class="cancel" on:click={() => typeOpen.set(false)}
            >{$t("common.cancel")}</button
          >
          <button class="send" on:click={submitTyped} disabled={!typed.trim()}
            >{$t("common.send")}</button
          >
        </div>
      </div>
    {/if}
  </div>
{/if}

<style>
  /* Centred above the views' fab row, over its buttons (fab is 3.4rem
     at bottom 1.3rem). The strip itself lets taps through. */
  .voice-overlay {
    --above-fab: calc(1.3rem + 3.4rem + 1.9rem + env(safe-area-inset-bottom));
    position: fixed;
    left: 50%;
    transform: translateX(-50%);
    bottom: var(--above-fab);
    width: min(34rem, calc(100vw - 1.6rem));
    max-height: calc(100dvh - var(--above-fab) - 1rem);
    z-index: 70; /* above modals (50) so it works while editing a record */
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.6rem;
    pointer-events: none;
  }
  .voice-overlay > :global(*) {
    pointer-events: auto;
  }

  /* Proposals waiting while the panel is folded: one tap brings it back. */
  .review {
    min-height: 44px;
    padding: 0 1.1rem;
    border: 0;
    border-radius: 999px;
    background: var(--teal);
    color: var(--on-teal);
    font-weight: 700;
    font-size: 0.95rem;
    box-shadow: var(--shadow-soft);
    cursor: pointer;
  }

  .typepanel {
    flex: 0 0 auto;
    width: 100%;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 16px;
    box-shadow: var(--shadow-soft);
    padding: 0.8rem;
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }
  .typepanel textarea {
    width: 100%;
    box-sizing: border-box;
    resize: vertical;
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 0.6rem 0.7rem;
    font: inherit;
    font-size: 1rem; /* 16px: iOS zooms into anything smaller */
    color: var(--ink);
    background: var(--paper);
  }
  .typeactions {
    display: flex;
    gap: 0.5rem;
    justify-content: flex-end;
  }
  .typeactions button {
    min-height: 44px;
    padding: 0 1.1rem;
    border-radius: 12px;
    border: 0;
    font-weight: 700;
    cursor: pointer;
  }
  .typeactions .send {
    background: var(--teal);
    color: var(--on-teal);
  }
  .typeactions .send:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .typeactions .cancel {
    background: var(--paper-deep);
    color: var(--ink);
  }
</style>
