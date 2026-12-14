<script lang="ts">
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // The host of a page from outside this repository (see
  // @holons/core/extensions): loads the extension's component and hands it
  // the holon on screen, the dashboard's HoloSphere, the language and who is
  // signed in (`ViewProps`). The palette below is what such a page is drawn
  // with: the same token names the kiosk uses, in the dashboard's colours.
  import { getContext } from "svelte";
  import type { ComponentType } from "svelte";
  import { page } from "$app/stores";
  import { viewLabel } from "@holons/core/extensions";
  import { ID } from "../../../../dashboard/store";
  import { extensionOf } from "$lib/extensions";
  import { telegramUser } from "$lib/stores/telegram";
  import { nostrPublicKey } from "$lib/stores/nostr";

  const holosphere = getContext("holosphere");

  $: if ($page.params.id && $page.params.id !== $ID) ID.set($page.params.id);
  $: view = extensionOf($page.params.view);

  // Who is signed in, as the extension may credit them.
  $: actor = $telegramUser
    ? {
        id: String($telegramUser.id),
        name:
          [$telegramUser.first_name, $telegramUser.last_name]
            .filter(Boolean)
            .join(" ") ||
          $telegramUser.username ||
          undefined,
      }
    : $nostrPublicKey
      ? { id: $nostrPublicKey }
      : null;

  const LANGS = ["en", "it", "es"];
  const lang =
    typeof navigator !== "undefined" &&
    LANGS.includes(navigator.language.slice(0, 2))
      ? navigator.language.slice(0, 2)
      : "en";

  let component: ComponentType | null = null;
  let failed = false;
  let loaded: string | null = null;

  $: if (view && view.id !== loaded) void open(view.id);

  async function open(id: string) {
    const v = extensionOf(id);
    if (!v) return;
    loaded = id;
    component = null;
    failed = false;
    try {
      const mod = await v.load();
      if (loaded === id) component = mod.default as ComponentType;
    } catch (err) {
      console.error(`[extensions] "${id}" did not load`, err);
      if (loaded === id) failed = true;
    }
  }
</script>

<svelte:head>
  <title>{view ? viewLabel(view, lang) : "Not found"}</title>
</svelte:head>

<div class="extension">
  {#if !view}
    <p class="note">This page is not part of this dashboard.</p>
  {:else if failed}
    <p class="note" role="alert">
      {viewLabel(view, lang)} did not load.
      <button type="button" on:click={() => view && open(view.id)}>
        Try again
      </button>
    </p>
  {:else if component && $ID}
    {#key $ID}
      <svelte:component
        this={component}
        holon={$ID}
        {holosphere}
        {lang}
        {actor}
      />
    {/key}
  {/if}
</div>

<style>
  .extension {
    /* The kiosk's token names, in the dashboard's dark colours. */
    --ink: #eef2f0;
    --ink-soft: #b3c0bd;
    --card: #1f2937;
    --line: #374151;
    --teal: #6366f1;
    --teal-ink: #c7d2fe;
    --on-teal: #fff;
    --teal-wash: #312e81;
    --danger: #fca5a5;
    --radius: 14px;
    --shadow-soft: none;
    --note-sun: #5a4a1e;
    --note-mint: #214233;
    --note-sky: #1d3a4a;
    --note-coral: #5a2f27;
    --note-lav: #3a3158;
    --note-lime: #3b4521;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    overflow-y: auto;
    color: var(--ink);
  }
  .note {
    margin: 3rem auto;
    text-align: center;
    color: var(--ink-soft);
  }
  .note button {
    margin-left: 0.5rem;
    min-height: 44px;
    padding: 0 1rem;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: transparent;
    color: var(--ink);
    cursor: pointer;
  }
</style>
