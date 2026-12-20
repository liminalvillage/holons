<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // Who is signed in, at the top of their own page: the name others see
  // them by — asked for once when all there is is a key, and theirs to
  // change — and, until they have copied it out, a reminder that the key on
  // this device is the only one there is.
  import { isPlaceholderName } from "@holons/core/identity";
  import Icon from "./Icon.svelte";
  import LoginCard from "./LoginCard.svelte";
  import SignInSheet from "./SignInSheet.svelte";
  import { currentUser, displayName, renameMyself } from "$lib/auth";
  import { t } from "$lib/i18n";
  import { nsecOf } from "$lib/login/nostrKey";
  import { needsName } from "$lib/names";
  import { showNotice } from "$lib/notice";
  import {
    keyBackedUp,
    noteKeyBackedUp,
    readRememberedKey,
  } from "$lib/rememberKey";
  import { getSessionSecret, sessionKeyPub } from "$lib/sessionKey";

  $: shown = $currentUser ? displayName($currentUser) : "";
  /** A key and nothing else: no name to greet by yet. */
  $: nameless =
    !!$currentUser &&
    $currentUser.provider !== "telegram" &&
    isPlaceholderName(shown, String($currentUser.id));
  $: canRename = !!$sessionKeyPub && $currentUser?.provider !== "telegram";
  /**
   * Their key has published no name (the relays said so): asked for here,
   * on their own card, until they give one. What the map already calls
   * them is offered as a start.
   */
  $: asking = canRename && !editing && (nameless || $needsName);
  let offered = false;
  $: if (asking && !offered) {
    offered = true;
    if (!name && !nameless) name = shown;
  }

  /**
   * Known, but the key is not held: after a reload the session comes back
   * and the key (kept in memory, or sealed behind its PIN) does not. Said
   * first, with the way to bring it back, before anything reads as empty.
   */
  $: unsigned = !!$currentUser && !$sessionKeyPub;
  $: remembered =
    unsigned &&
    readRememberedKey()?.pubkey === String($currentUser?.id).toLowerCase();
  let signingIn = false;

  let editing = false;
  let name = "";
  let busy = false;
  async function save() {
    if (!name.trim() || busy) return;
    busy = true;
    try {
      // Asked for because none was found: one they had published stands.
      await renameMyself(name, { fill: !editing });
      editing = false;
      name = "";
    } catch {
      showNotice($t("claim.failed"));
    } finally {
      busy = false;
    }
  }

  let backed = true;
  $: backed = $sessionKeyPub ? keyBackedUp($sessionKeyPub) : true;
  let revealed = "";
  function reveal() {
    const secret = getSessionSecret();
    revealed = secret ? nsecOf(secret) : "";
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(revealed);
      if ($sessionKeyPub) noteKeyBackedUp($sessionKeyPub);
      showNotice($t("me.backup.done"));
      revealed = "";
      backed = true;
    } catch {
      showNotice($t("login.copyFailed"));
    }
  }
</script>

<header class="hello">
  <h1>
    {nameless ? $t("me.helloNameless") : $t("me.hello", { name: shown })}
  </h1>
  {#if canRename && !nameless && !editing}
    <button
      class="edit"
      aria-label={$t("me.rename")}
      on:click={() => {
        name = shown;
        editing = true;
      }}><Icon name="edit" /></button
    >
  {/if}
</header>

{#if unsigned}
  <div class="notice warn relogin">
    <p>{$t("account.unsigned")}</p>
    {#if remembered}
      <LoginCard />
    {:else}
      <button class="btn small" on:click={() => (signingIn = true)}
        ><Icon name="key" />{$t("account.signInAgain")}</button
      >
    {/if}
  </div>
{/if}
{#if signingIn}
  <SignInSheet start="import" on:close={() => (signingIn = false)} />
{/if}

{#if asking}<p class="muted ask">{$t("me.nameAsk")}</p>{/if}
{#if canRename && (asking || editing)}
  <form class="namer" on:submit|preventDefault={save}>
    <label class="sr-only" for="my-name">{$t("login.nameField")}</label>
    <input
      id="my-name"
      bind:value={name}
      maxlength="60"
      placeholder={$t("login.namePlaceholder")}
      autocomplete="name"
    />
    <button class="btn" type="submit" disabled={busy || !name.trim()}
      >{$t("common.save")}</button
    >
  </form>
{/if}

{#if !backed && $sessionKeyPub}
  <div class="notice warn backup">
    <p>{$t("me.backup.lead")}</p>
    {#if revealed}
      <code>{revealed}</code>
      <button class="btn small" on:click={copy}
        ><Icon name="copy" />{$t("me.backup.copy")}</button
      >
    {:else}
      <button class="btn quiet small" on:click={reveal}
        ><Icon name="key" />{$t("me.backup.show")}</button
      >
    {/if}
  </div>
{/if}

<style>
  .hello {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .hello h1 {
    font-size: 1.6rem;
    line-height: 1.2;
    overflow-wrap: anywhere;
  }
  .edit {
    flex: 0 0 auto;
    width: 44px;
    height: 44px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 999px;
    font-size: 1.1rem;
    color: var(--muted);
  }
  .ask {
    margin-top: 10px;
    font-size: 0.92rem;
  }
  .namer {
    display: flex;
    gap: 8px;
    margin-top: 10px;
  }
  .namer input {
    flex: 1 1 auto;
    min-width: 0;
    min-height: var(--tap);
    padding: 0 14px;
    border-radius: 14px;
    border: 1.5px solid var(--line);
    background: var(--card);
    color: var(--ink);
    font: inherit;
    font-size: 16px;
  }
  .relogin {
    display: grid;
    gap: 8px;
    justify-items: start;
    margin-top: 12px;
  }
  .backup {
    display: grid;
    gap: 8px;
    justify-items: start;
    margin-top: 14px;
  }
  .backup code {
    font-size: 0.78rem;
    word-break: break-all;
  }
  .small {
    min-height: 40px;
    padding: 0 14px;
    font-size: 0.86rem;
  }
</style>
