<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // Back after a reload: the key this device keeps sealed under a PIN
  // (lib/rememberKey.ts) is asked for once, wherever the person landed, so
  // they carry on as themselves instead of finding their tools gone. Waved
  // off, it stays away until the next load — the PIN step is still on the
  // sign-in card.
  import { onMount, tick } from "svelte";
  import { shortId } from "@holons/core/identity";
  import BottomSheet from "./BottomSheet.svelte";
  import PinSheet from "./PinSheet.svelte";
  import { currentUser, resumeKeyLogin } from "$lib/auth";
  import { t } from "$lib/i18n";
  import {
    forgetRememberedKey,
    readRememberedKey,
    unlockRememberedKey,
    type RememberedKey,
  } from "$lib/rememberKey";
  import { sessionKeyPub } from "$lib/sessionKey";

  /** Who is signed in has been worked out (the session cookie was read). */
  export let ready = false;

  let remembered: RememberedKey | null = null;
  let waved = false;
  let busy = false;
  let error = "";
  let wrong = 0;
  onMount(() => (remembered = readRememberedKey()));

  // The remembered key's own holder (or nobody signed in), and no key held.
  $: open =
    ready &&
    !waved &&
    !!remembered &&
    !$sessionKeyPub &&
    (!$currentUser ||
      String($currentUser.id).toLowerCase() === remembered.pubkey);

  async function unlock(pin: string) {
    if (!remembered || busy) return;
    busy = true;
    error = "";
    try {
      // Opening the seal is slow on purpose: let the busy state paint first.
      await tick();
      await new Promise((r) => setTimeout(r, 30));
      const secret = unlockRememberedKey(pin, remembered);
      if (!secret) {
        wrong += 1;
        error = $t("login.pinWrong");
        return;
      }
      await resumeKeyLogin(secret, remembered.provider, remembered.label);
    } finally {
      busy = false;
    }
  }

  function forget() {
    forgetRememberedKey();
    remembered = null;
  }
</script>

{#if open && remembered}
  <BottomSheet
    title={$t("login.pinEnterTitle")}
    on:close={() => (waved = true)}
  >
    <PinSheet
      mode="enter"
      bare
      label={remembered.label || shortId(remembered.pubkey)}
      {error}
      {busy}
      canForget={wrong >= 3}
      on:pin={(e) => void unlock(e.detail)}
      on:back={() => (waved = true)}
      on:forget={forget}
    />
  </BottomSheet>
{/if}
