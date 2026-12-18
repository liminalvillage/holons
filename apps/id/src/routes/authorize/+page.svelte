<!--
SPDX-License-Identifier: AGPL-3.0-or-later
SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
-->
<script lang="ts">
  import SignIn from "$lib/SignIn.svelte";
  import { errorText, t } from "$lib/i18n";

  let { data, form } = $props();
  const lang = $derived(data.lang);
  const q = $derived("query" in data && data.query ? `&${data.query}` : "");
  const who = $derived("who" in data && data.who ? data.who.label || data.who.name || "" : "");
</script>

{#if data.step === "unknown-app"}
  <h1>{t(lang, "unknown.title")}</h1>
  <p class="lead">{t(lang, "unknown.lead")}</p>
{:else if data.step === "unavailable"}
  <h1>{t(lang, "unavailable.title")}</h1>
  <p class="lead">{t(lang, "unavailable.lead")}</p>
{:else if data.step === "suspended"}
  <h1>{t(lang, "suspended.title")}</h1>
  <p class="lead">{t(lang, "suspended.lead", { who })}</p>
  <form method="POST" action="?/switch{q}"><button class="button">{t(lang, "continue.switch")}</button></form>
{:else if data.step === "signin" || data.step === "code" || data.step === "prove"}
  <SignIn
    {lang}
    step={data.step}
    title={data.step === "prove" ? t(lang, "prove.title") : t(lang, "signin.title", { app: data.app.name })}
    lead={data.step === "prove" ? t(lang, "prove.lead") : t(lang, "signin.lead")}
    methods={data.methods}
    sentTo={data.sentTo}
    hint={data.hint}
    query={data.query}
    returnTo="/authorize?{data.query}"
    {form}
  />
  {#if data.step === "prove"}
    <div class="row">
      <form method="POST" action="?/switch{q}"><button class="plain">{t(lang, "continue.switch")}</button></form>
    </div>
  {/if}
{:else if data.step === "continue"}
  <h1>{t(lang, "continue.title", { app: data.app.name })}</h1>
  <p class="lead">{t(lang, "continue.as", { who })}</p>
  {#if form?.error}<p class="problem" role="alert">{errorText(lang, form.error)}</p>{/if}
  <form method="POST" action="?/continue{q}">
    <button class="button go">{t(lang, "continue.go", { who: data.who.name || who })}</button>
  </form>
  <div class="row">
    <form method="POST" action="?/switch{q}"><button class="plain">{t(lang, "continue.switch")}</button></form>
  </div>
{:else if data.step === "consent"}
  <h1>{t(lang, "consent.title", { app: data.app.name })}</h1>
  <p class="lead">{t(lang, "consent.lead", { app: data.app.name, who })}</p>
  {#if form?.error}<p class="problem" role="alert">{errorText(lang, form.error)}</p>{/if}
  <div class="stack">
    <form method="POST" action="?/allow{q}"><button class="button go">{t(lang, "consent.allow", { app: data.app.name })}</button></form>
    <form method="POST" action="?/deny{q}"><button class="button">{t(lang, "consent.deny")}</button></form>
  </div>
  <div class="row">
    <form method="POST" action="?/switch{q}"><button class="plain">{t(lang, "continue.switch")}</button></form>
  </div>
{/if}
