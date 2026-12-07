<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  // Sign in with WhatsApp or Signal: a one-time code to send the deployment's
  // bot from the person's own account, then wait for the bot to vouch for it
  // (/api/auth/chat/status; @holons/auth-server chat-login). On the wall
  // screen the QR code is the way in: the person scans it and their phone
  // opens the chat (WhatsApp with the message already typed).
  import { createEventDispatcher, onDestroy, onMount } from "svelte";
  import { apiFetch, isNative, setNativeSession } from "$lib/native/api";
  import { initAuth } from "$lib/auth";
  import { t } from "$lib/i18n";

  export let provider: "whatsapp" | "signal";

  const dispatch = createEventDispatcher<{ back: void }>();
  const NAME = { whatsapp: "WhatsApp", signal: "Signal" } as const;

  type Started = {
    url: string;
    number: string;
    text: string;
    ticket: string;
    expiresAt: number;
  };
  let started: Started | null = null;
  let qr = "";
  let error = "";
  let finishing = false;
  let copied = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  async function start() {
    error = "";
    started = null;
    qr = "";
    try {
      const res = await apiFetch("/api/auth/chat/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          returnTo: location.pathname + location.search,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || $t("login.chatFailed"));
      started = body as Started;
      const QR = await import("qrcode");
      qr = await QR.toDataURL(started.url, { margin: 1, width: 200 });
      schedule(2500);
    } catch (e) {
      error = (e as Error)?.message || $t("login.chatFailed");
    }
  }

  function schedule(ms: number) {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(poll, ms);
  }

  async function poll() {
    if (!started || stopped || finishing) return;
    if (document.visibilityState === "hidden") return schedule(2000);
    try {
      const res = await apiFetch("/api/auth/chat/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticket: started.ticket }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        error = body?.error || $t("login.chatExpired");
        started = null;
        return;
      }
      if (body.pending) return schedule(2000);
      finishing = true;
      // The app holds its session as a bearer token.
      if (isNative && body.session) await setNativeSession(body.session);
      // Same restore as after any login: the session brings the key.
      await initAuth();
    } catch {
      schedule(4000); // offline for a moment: keep waiting
    }
  }

  function onVisible() {
    if (document.visibilityState === "visible" && started && !finishing)
      schedule(0);
  }

  async function copy() {
    if (!started) return;
    try {
      await navigator.clipboard.writeText(started.text);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch {
      /* the text stays selectable */
    }
  }

  onMount(() => {
    document.addEventListener("visibilitychange", onVisible);
    void start();
  });
  onDestroy(() => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (typeof document !== "undefined")
      document.removeEventListener("visibilitychange", onVisible);
  });
</script>

<div class="chat" aria-live="polite">
  {#if finishing}
    <p>{$t("login.chatDone")}</p>
  {:else if started}
    <p>{$t("login.chatSend", { app: NAME[provider] })}</p>
    <button class="code" type="button" on:click={copy}>
      <span>{started.text}</span>
      <small>{copied ? $t("login.copied") : $t("login.copy")}</small>
    </button>
    {#if qr}
      <img
        class="qr"
        src={qr}
        width="200"
        height="200"
        alt={$t("login.chatScan")}
      />
      <p class="small">{$t("login.chatScan")}</p>
    {/if}
    <a
      class="open"
      href={started.url}
      target="_blank"
      rel="noopener noreferrer"
    >
      {provider === "whatsapp"
        ? $t("login.chatOpenWhatsapp")
        : $t("login.chatOpenSignal")}
    </a>
    <p class="small">{$t("login.chatNumber", { number: started.number })}</p>
    <p class="waiting">
      <span class="dot" aria-hidden="true"></span>
      {$t("login.chatWaiting")}
    </p>
  {:else if error}
    <p class="error" role="alert">{error}</p>
    <button class="open" type="button" on:click={start}
      >{$t("login.chatRetry")}</button
    >
  {:else}
    <p>{$t("login.chatStarting")}</p>
  {/if}
  <button class="link" type="button" on:click={() => dispatch("back")}
    >{$t("login.chatBack")}</button
  >
</div>

<style>
  .chat {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.6rem;
    max-width: 22rem;
    margin: 0 auto;
  }
  p {
    margin: 0;
    color: var(--ink-soft);
    line-height: 1.45;
  }
  .small {
    font-size: 0.78rem;
    color: var(--muted);
  }
  .code {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    width: 100%;
    min-height: 48px;
    padding: 0 1rem;
    border-radius: 14px;
    border: 1px dashed var(--teal-ink);
    background: var(--paper-deep);
    color: var(--ink);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 1.1rem;
    font-weight: 700;
    user-select: all;
  }
  .code small {
    font-family: inherit;
    font-size: 0.72rem;
    color: var(--muted);
  }
  .qr {
    border-radius: 10px;
    background: #fff;
  }
  .open {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    min-height: 48px;
    border-radius: 14px;
    font-weight: 700;
    color: var(--on-teal);
    background: var(--teal);
    text-decoration: none;
  }
  .open:active,
  .code:active {
    transform: scale(0.97);
  }
  .waiting {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.85rem;
  }
  .dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    background: var(--teal);
    animation: pulse 1.2s ease-in-out infinite;
  }
  @media (prefers-reduced-motion: reduce) {
    .dot {
      animation: none;
    }
  }
  @keyframes pulse {
    50% {
      opacity: 0.3;
    }
  }
  .error {
    color: var(--danger);
    font-size: 0.85rem;
  }
  .link {
    min-height: 44px;
    background: transparent;
    color: var(--ink-soft);
    font-size: 0.85rem;
    text-decoration: underline;
  }
</style>
