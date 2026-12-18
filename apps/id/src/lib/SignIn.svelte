<!--
SPDX-License-Identifier: AGPL-3.0-or-later
SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

The steps before a person is signed in, shared by /authorize and /account:
an address or a provider, then the code. Plain forms: they work before any
script loads, which is when an in-app browser tab is most often used.
-->
<script lang="ts">
  import { errorText, t, type Lang } from "$lib/i18n";

  interface Methods {
    email: boolean;
    telegram: boolean;
    providers: { id: string; label: string }[];
    chats: { id: string; label: string }[];
  }

  let {
    lang,
    step,
    title,
    lead = "",
    methods,
    sentTo = null,
    hint = "",
    query = "",
    returnTo,
    form = null,
  }: {
    lang: Lang;
    /** signin: choose a way in. prove: an address for a provider sign-in. code: type the code. */
    step: "signin" | "prove" | "code";
    title: string;
    lead?: string;
    methods: Methods;
    sentTo?: string | null;
    hint?: string;
    /** The page's own query, kept on every form post. */
    query?: string;
    /** Where a provider round trip comes back to. */
    returnTo: string;
    form?: { error?: string; email?: string; left?: number } | null;
  } = $props();

  const q = $derived(query ? `&${query}` : "");
  const problem = $derived(errorText(lang, form?.error, { left: form?.left }));
  const back = $derived(encodeURIComponent(returnTo));
</script>

{#if step === "code"}
  <h1>{t(lang, "code.title")}</h1>
  <p class="lead">{t(lang, "code.lead", { email: sentTo ?? "" })}</p>
  {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
  <form method="POST" action="?/code{q}">
    <div class="field">
      <label for="code">{t(lang, "code.label")}</label>
      <!-- svelte-ignore a11y_autofocus -->
      <input
        id="code"
        class="code"
        name="code"
        type="text"
        inputmode="numeric"
        autocomplete="one-time-code"
        pattern="[0-9 \-]*"
        maxlength="9"
        required
        autofocus
      />
    </div>
    <button class="button go">{t(lang, "code.go")}</button>
  </form>
  <div class="row">
    <form method="POST" action="?/email{q}">
      <input type="hidden" name="email" value={sentTo ?? ""} />
      <button class="plain">{t(lang, "code.again")}</button>
    </form>
    <form method="POST" action="?/back{q}">
      <button class="plain">{t(lang, "code.back")}</button>
    </form>
  </div>
{:else}
  <h1>{title}</h1>
  {#if lead}<p class="lead">{lead}</p>{/if}
  {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
  {#if methods.email}
    <form method="POST" action="?/email{q}">
      <div class="field">
        <label for="email">{t(lang, "email.label")}</label>
        <!-- svelte-ignore a11y_autofocus -->
        <input
          id="email"
          name="email"
          type="email"
          autocomplete="email"
          autocapitalize="off"
          spellcheck="false"
          required
          autofocus
          value={form?.email ?? hint}
          aria-describedby="email-help"
        />
      </div>
      <button class="button go">{t(lang, step === "prove" ? "prove.go" : "email.go")}</button>
      {#if step === "signin"}<p id="email-help" class="note" style="margin-top:0.6rem">{t(lang, "email.help")}</p>{/if}
    </form>
  {/if}
  {#if step === "signin" && (methods.providers.length || methods.telegram || methods.chats.length)}
    <div class="stack" class:others={methods.email}>
      {#each methods.providers as p}
        <a class="button" href="/oidc/{p.id}/login?returnTo={back}" rel="nofollow">{t(lang, "provider.go", { name: p.label })}</a>
      {/each}
      {#if methods.telegram}
        <a class="button" href="/telegram/login?returnTo={back}" rel="nofollow">{t(lang, "provider.go", { name: "Telegram" })}</a>
      {/if}
      {#each methods.chats as c}
        <a class="button" href="/chat/{c.id}/start?returnTo={back}" rel="nofollow">{t(lang, "provider.go", { name: c.label })}</a>
      {/each}
    </div>
  {/if}
  {#if !methods.email && !methods.providers.length && !methods.telegram && !methods.chats.length}
    <p class="problem">{t(lang, "unavailable.title")}</p>
  {/if}
{/if}
