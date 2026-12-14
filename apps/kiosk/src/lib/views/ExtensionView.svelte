<script lang="ts">
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // The host of a screen from outside this repository (see
  // @holons/core/extensions): loads the extension's component and hands it
  // the holon on screen, the kiosk's HoloSphere, the language and who is
  // signed in (`ViewProps`). What it shows is the extension's business; the
  // palette tokens of app.css are there for it to use.
  import type { ComponentType } from "svelte";
  import { viewLabel, type ViewExtension } from "@holons/core/extensions";
  import Icon from "$lib/components/Icon.svelte";
  import { getHolosphere } from "$lib/holosphere";
  import { holonId } from "$lib/stores";
  import { lang, t } from "$lib/i18n";
  import { currentUser, displayName } from "$lib/auth";

  export let view: ViewExtension;

  // Who is signed in on this device, as the extension may credit them.
  $: actor = $currentUser
    ? { id: String($currentUser.id), name: displayName($currentUser) }
    : null;

  let component: ComponentType | null = null;
  let holosphere: unknown = null;
  let failed = false;

  $: void open(view);

  async function open(v: ViewExtension) {
    component = null;
    failed = false;
    try {
      const [mod, hs] = await Promise.all([v.load(), getHolosphere()]);
      if (v !== view) return;
      holosphere = hs;
      component = mod.default as ComponentType;
    } catch (err) {
      console.error(`[extensions] "${v.id}" did not load`, err);
      if (v === view) failed = true;
    }
  }
</script>

{#if component && $holonId}
  {#key $holonId}
    <svelte:component
      this={component}
      holon={$holonId}
      {holosphere}
      lang={$lang}
      {actor}
    />
  {/key}
{:else if failed}
  <!-- The screen's own module did not load (offline, or a build without it):
       say which one, and offer another go. -->
  <div class="failed" role="alert">
    <span class="mark"><Icon name="warning" /></span>
    <span>{viewLabel(view, $lang)}</span>
    <button type="button" on:click={() => open(view)}>
      <Icon name="repeat" />
      {$t("login.chatRetry")}
    </button>
  </div>
{/if}

<style>
  .failed {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.75rem;
    margin: 3rem auto;
    color: var(--ink);
    font-size: 1.1rem;
  }
  .mark {
    font-size: 2rem;
    color: var(--danger);
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 44px;
    padding: 0 1.1rem;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: transparent;
    color: var(--ink);
    font: inherit;
    cursor: pointer;
  }
</style>
