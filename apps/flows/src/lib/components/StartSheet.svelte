<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // Start a pot from nothing: it needs a name, and nothing else. Core founds
  // it with the key signed in here — that key is its first admin — and the
  // next screen is the pot itself, asking who it passes money to. What it is
  // for, and a better name, can be written there at any time.
  //
  // Only a person's own key may start one: a Telegram sign-in writes with a
  // key this browser holds, and clearing the browser would orphan the pot.
  // So without one, the same sheet makes one (or takes one pasted in) and
  // starts the pot in the same breath.
  //
  // On a device with no Pot yet, what is started here is the Pot: the root
  // the map opens on, and that others are invited into.
  import { HOLON_NAME_MAX } from "@holons/core/flows";
  import { createEventDispatcher } from "svelte";
  import BottomSheet from "./BottomSheet.svelte";
  import LoginCard from "./LoginCard.svelte";
  import NostrKeySheet from "./NostrKeySheet.svelte";
  import { currentUser, loginWithKey, type KeyLoginOptions } from "$lib/auth";
  import { failure } from "$lib/format";
  import { t } from "$lib/i18n";
  import type { ProviderLogin } from "$lib/login/types";
  import { showNotice } from "$lib/notice";
  import { readRememberedKey } from "$lib/rememberKey";
  import { sessionKeyPub } from "$lib/sessionKey";
  import { start } from "$lib/start";

  /** A name already typed where the sheet was opened from. */
  export let name = "";

  const dispatch = createEventDispatcher<{ close: void; started: string }>();

  let busy = false;
  let error = "";
  /** This person's key, still sealed on this device behind its PIN. */
  $: remembered =
    !$sessionKeyPub && !!$currentUser
      ? readRememberedKey()?.pubkey === String($currentUser.id).toLowerCase()
      : false;

  async function go() {
    if (!name.trim() || busy) return;
    busy = true;
    error = "";
    try {
      const holon = await start({ name });
      showNotice($t("start.done", { name: name.trim() }));
      dispatch("started", holon);
    } catch (err) {
      error = failure($t("start.failed"), err);
    } finally {
      busy = false;
    }
  }

  /** The key arrives: sign in, and start the pot when it is already named. */
  async function keyed(d: ProviderLogin & KeyLoginOptions) {
    if (busy) return;
    busy = true;
    error = "";
    try {
      await loginWithKey(d, { pin: d.pin, name: d.name, fill: d.fill });
    } catch (err) {
      error = failure($t("login.failed"), err);
      busy = false;
      return;
    }
    busy = false;
    if (name.trim()) await go();
  }
</script>

<BottomSheet title={$t("start.title")} on:close={() => dispatch("close")}>
  <form on:submit|preventDefault={go}>
    <label class="field">
      <span>{$t("start.name")}</span>
      <!-- svelte-ignore a11y_autofocus -->
      <input
        bind:value={name}
        maxlength={HOLON_NAME_MAX}
        placeholder={$t("start.namePlaceholder")}
        autocomplete="off"
        enterkeyhint="go"
        autofocus={!name}
        required
      />
    </label>
    {#if $sessionKeyPub}
      {#if error}<p class="notice warn" role="alert">{error}</p>{/if}
      <button class="btn wide" type="submit" disabled={busy || !name.trim()}
        >{busy ? $t("start.starting") : $t("start.go")}</button
      >
    {/if}
  </form>
  {#if !$sessionKeyPub}
    <p class="muted lead">{$t("start.keyNeeded")}</p>
    {#if remembered}
      <LoginCard />
    {:else}
      <NostrKeySheet
        back={false}
        {busy}
        go={name.trim() ? $t("start.go") : ""}
        on:login={(e) => void keyed(e.detail)}
      />
    {/if}
    {#if error}<p class="notice warn" role="alert">{error}</p>{/if}
  {/if}
</BottomSheet>

<style>
  .lead {
    margin: 4px 0 12px;
    font-size: 0.9rem;
  }
  .field {
    display: grid;
    gap: 4px;
    margin: 4px 0 12px;
  }
  .field span {
    font-size: 0.82rem;
    font-weight: 700;
    color: var(--ink-soft);
  }
  input {
    width: 100%;
    min-height: var(--tap);
    padding: 12px 14px;
    border-radius: 12px;
    border: 1.5px solid var(--line);
    background: var(--paper);
    color: var(--ink);
    font: inherit;
    font-size: 16px;
  }
  .wide {
    width: 100%;
  }
</style>
