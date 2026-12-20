<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // Someone signed in whose key has published no name: asked once, lightly,
  // where they are about to act — one short field in the page, never a
  // sheet over it. Saved, the name is theirs everywhere (their kind 0);
  // waved off, it does not come back on this device — their own page still
  // asks.
  import { currentUser, displayName, renameMyself } from "$lib/auth";
  import { isPlaceholderName } from "@holons/core/identity";
  import { t } from "$lib/i18n";
  import { nameAsked, needsName, noteNameAsked } from "$lib/names";
  import { showNotice } from "$lib/notice";
  import { sessionKeyPub } from "$lib/sessionKey";

  let waved = "";
  $: key = $sessionKeyPub ?? "";
  $: open =
    !!key &&
    $needsName &&
    !!$currentUser &&
    $currentUser.provider !== "telegram" &&
    waved !== key &&
    !nameAsked(key);

  let name = "";
  let started = "";
  // What the map already calls them is a start, not an answer.
  $: if (open && started !== key && $currentUser) {
    started = key;
    const shown = displayName($currentUser);
    name = isPlaceholderName(shown, key) ? "" : shown;
  }
  let busy = false;

  async function save() {
    if (!name.trim() || busy) return;
    busy = true;
    try {
      await renameMyself(name, { fill: true });
      showNotice($t("me.nameSaved", { name: name.trim() }));
    } catch {
      showNotice($t("claim.failed"));
    } finally {
      busy = false;
    }
  }
  function notNow() {
    noteNameAsked(key);
    waved = key;
  }
</script>

{#if open}
  <form class="card prompt" on:submit|preventDefault={save}>
    <label for="name-prompt">{$t("me.nameAsk")}</label>
    <div class="row">
      <input
        id="name-prompt"
        bind:value={name}
        maxlength="60"
        placeholder={$t("login.namePlaceholder")}
        autocomplete="name"
      />
      <button class="btn small" type="submit" disabled={busy || !name.trim()}
        >{$t("common.save")}</button
      >
    </div>
    <button class="later" type="button" on:click={notNow}
      >{$t("me.nameNotNow")}</button
    >
  </form>
{/if}

<style>
  .prompt {
    display: grid;
    gap: 8px;
    margin: 12px 0;
    padding: 12px 14px;
  }
  label {
    font-size: 0.9rem;
    color: var(--ink-soft);
  }
  .row {
    display: flex;
    gap: 8px;
  }
  input {
    flex: 1 1 auto;
    min-width: 0;
    min-height: var(--tap);
    padding: 0 14px;
    border-radius: 12px;
    border: 1.5px solid var(--line);
    background: var(--paper);
    color: var(--ink);
    font: inherit;
    font-size: 16px;
  }
  .small {
    min-height: var(--tap);
    padding: 0 16px;
  }
  .later {
    justify-self: start;
    min-height: 36px;
    font: inherit;
    font-size: 0.84rem;
    font-weight: 700;
    color: var(--muted);
  }
</style>
