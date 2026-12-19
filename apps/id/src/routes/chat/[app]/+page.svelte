<!--
SPDX-License-Identifier: AGPL-3.0-or-later
SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

The code to send the bot, and the wait for it. The person often leaves for
the chat app and comes back later, in an in-app browser that was paused
meanwhile: the page asks again whenever it is shown, and the plain forms
below do the same without a script.
-->
<script lang="ts">
  import { t } from "$lib/i18n";

  let { data, form } = $props();
  const lang = $derived(data.lang);

  type State = "pending" | "done" | "none" | "off" | "expired" | "used" | "gone" | "rate";
  let state = $state<State>("pending");
  const asked = $derived((form?.state as State | undefined) ?? null);
  const shown = $derived<State>(asked && asked !== "pending" ? asked : state);
  const over = $derived(["none", "off", "expired", "used", "gone", "rate"].includes(shown));

  $effect(() => {
    if (data.step !== "wait") return;
    const app = data.app;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let asking = false;

    async function ask() {
      if (stopped || asking || document.visibilityState === "hidden") return;
      asking = true;
      try {
        const res = await fetch(`/chat/${app}/status`, { method: "POST" });
        const out = await res.json();
        if (out.state === "done" && typeof out.to === "string") {
          stopped = true;
          location.replace(out.to);
          return;
        }
        if (out.state !== "pending") {
          stopped = true;
          state = out.state;
        }
      } catch {
        /* offline for a moment: the next round asks again */
      } finally {
        asking = false;
        next();
      }
    }
    function next() {
      if (timer) clearTimeout(timer);
      timer = stopped ? null : setTimeout(ask, 2500);
    }
    // Back from the chat app: ask at once.
    const back = () => {
      if (document.visibilityState === "visible") ask();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("pageshow", back);
    window.addEventListener("focus", back);
    ask();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("pageshow", back);
      window.removeEventListener("focus", back);
    };
  });
</script>

{#if data.step === "none"}
  <h1>{t(lang, "chat.title", { name: data.name })}</h1>
  <p class="lead">{t(lang, "chat.none", { name: data.name })}</p>
  <div class="stack">
    <a class="button go" href="/chat/{data.app}/start" rel="nofollow">{t(lang, "chat.again")}</a>
    <a class="button" href="/account">{t(lang, "chat.cancel")}</a>
  </div>
{:else}
  <h1>{t(lang, data.link ? "ways.add" : "chat.title", { name: data.name })}</h1>
  {#if over}
    <p class="problem" role="alert">{t(lang, `chat.${shown === "none" ? "gone" : shown}` as "chat.gone")}</p>
    <form method="POST" action="?/again"><button class="button go">{t(lang, "chat.again")}</button></form>
  {:else}
    <p class="lead">{t(lang, "chat.lead", { name: data.name })}</p>
    <p class="chat-code" aria-label={t(lang, "chat.code")}>{data.code}</p>
    <a class="button go" href={data.url} rel="noopener">{t(lang, "chat.open", { name: data.name })}</a>
    <p class="note" style="margin-top:0.9rem">{t(lang, "chat.other", { text: data.text, number: data.number, name: data.name })}</p>
    <p class="note" role="status" aria-live="polite">{form?.state === "pending" ? t(lang, "chat.notYet") : t(lang, "chat.waiting")}</p>
    <form method="POST" action="?/check"><button class="button">{t(lang, "chat.check")}</button></form>
    <p class="note" style="margin-top:0.9rem">{t(lang, "chat.warn")}</p>
  {/if}
  <div class="row">
    <form method="POST" action="?/cancel"><button class="plain">{t(lang, "chat.cancel")}</button></form>
  </div>
{/if}

<style>
  .chat-code {
    margin: 0.5rem 0 1.25rem;
    font-size: 2rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.18em;
    text-align: center;
    user-select: all;
  }
</style>
