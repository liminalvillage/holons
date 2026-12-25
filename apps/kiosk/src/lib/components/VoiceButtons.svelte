<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  import Icon from "$lib/components/Icon.svelte";
  //
  // The talk button and its typed twin, rendered by each view INSIDE its fab
  // row: [⌨] [🎤] [＋] in the middle, clear of any drawer the row avoids.
  // Hold to talk, let go to send: red while it records, a turning ring while
  // the request is being understood. The answer is the panel of proposals
  // (VoiceWidget). Renders nothing unless the server offers voice.
  import { holonId } from "$lib/stores";
  import { t } from "$lib/i18n";
  import {
    available,
    speech,
    status,
    typeOpen,
    startRecording,
    stopRecording,
  } from "$lib/voice/controller";

  function press(e: PointerEvent) {
    // Keep the press while the finger wanders off the button mid-sentence.
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    void startRecording();
  }

  const isTalkKey = (e: KeyboardEvent) => e.key === " " || e.key === "Enter";
  function keyDown(e: KeyboardEvent) {
    if (!isTalkKey(e)) return;
    e.preventDefault();
    if (!e.repeat) void startRecording();
  }
</script>

{#if $available && $holonId}
  <div class="voice-dock">
    <button
      class="fab-btn"
      class:open={$typeOpen}
      aria-label={$t("voice.typeAria")}
      title={$t("voice.typeAria")}
      aria-expanded={$typeOpen}
      on:click={() => typeOpen.update((v) => !v)}
    >
      <Icon name="keyboard" />
    </button>
    {#if $speech}
      <button
        class="fab-btn mic"
        class:live={$status === "recording"}
        class:working={$status === "working"}
        aria-label={$t("voice.holdToTalk")}
        aria-pressed={$status === "recording"}
        aria-busy={$status === "working"}
        title={$t("voice.holdToTalk")}
        on:pointerdown|preventDefault={press}
        on:pointerup={() => stopRecording()}
        on:pointercancel={() => stopRecording()}
        on:keydown={keyDown}
        on:keyup={(e) => isTalkKey(e) && stopRecording()}
        on:blur={() => stopRecording()}
        on:contextmenu|preventDefault
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3Zm5.6-3a.9.9 0 1 1 1.8.1A7.5 7.5 0 0 1 13 17.9V20h2.1a.9.9 0 1 1 0 1.8H8.9a.9.9 0 1 1 0-1.8H11v-2.1A7.5 7.5 0 0 1 4.6 11a.9.9 0 1 1 1.8-.1 5.6 5.6 0 0 0 11.2.1Z"
            fill="currentColor"
          />
        </svg>
      </button>
    {/if}
  </div>
{/if}

<style>
  .voice-dock {
    display: flex;
    align-items: center;
    gap: 0.8rem;
  }
  .fab-btn {
    position: relative;
    width: 3.4rem;
    height: 3.4rem;
    border-radius: 50%;
    border: 0;
    font-size: 1.5rem;
    line-height: 1;
    color: var(--on-teal);
    background: var(--teal);
    box-shadow: 0 10px 24px rgba(14, 107, 102, 0.4);
    display: grid;
    place-items: center;
    cursor: pointer;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    -webkit-tap-highlight-color: transparent;
    transition:
      transform 0.12s ease,
      background 0.15s ease;
  }
  .fab-btn:active {
    transform: scale(0.92);
    background: var(--teal-deep);
  }
  .fab-btn.open {
    background: var(--teal-deep);
  }
  .fab-btn svg {
    width: 1.6rem;
    height: 1.6rem;
    pointer-events: none;
  }
  .mic {
    touch-action: none;
  }
  .mic.live {
    background: #dc2626;
    animation: voice-pulse 1.2s ease-in-out infinite;
  }
  .mic.working::after {
    content: "";
    position: absolute;
    inset: -6px;
    border-radius: 50%;
    border: 3px solid var(--line);
    border-top-color: var(--teal);
    animation: voice-turn 0.8s linear infinite;
  }
  @keyframes voice-pulse {
    0%,
    100% {
      box-shadow: 0 0 0 0 rgba(220, 38, 38, 0.45);
    }
    50% {
      box-shadow: 0 0 0 14px rgba(220, 38, 38, 0);
    }
  }
  @keyframes voice-turn {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .mic.live {
      animation: none;
      box-shadow: 0 0 0 6px rgba(220, 38, 38, 0.35);
    }
    .mic.working::after {
      animation-duration: 3s;
    }
  }
</style>
