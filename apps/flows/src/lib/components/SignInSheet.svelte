<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // Signing in with one's own key, as a sheet over whatever asked for it —
  // a page that needs the key again after a reload, an action that only a
  // signed-in person may take. Closes itself once the key is held.
  import { createEventDispatcher } from "svelte";
  import BottomSheet from "./BottomSheet.svelte";
  import NostrKeySheet from "./NostrKeySheet.svelte";
  import { loginWithKey, type KeyLoginOptions } from "$lib/auth";
  import type { ProviderLogin } from "$lib/login/types";
  import { failure } from "$lib/format";
  import { t } from "$lib/i18n";

  /** The tab to open on (see `NostrKeySheet`). */
  export let start: "import" | "create" | undefined = undefined;
  /** What signing in is the first half of ("Ask to join Radio"), when it is one. */
  export let title = "";
  /** One line under it: why a key is shown. */
  export let lead = "";

  const dispatch = createEventDispatcher<{ close: void; done: void }>();
  let busy = false;
  let error = "";

  async function keyed(d: ProviderLogin & KeyLoginOptions) {
    busy = true;
    error = "";
    try {
      await loginWithKey(d, { pin: d.pin, name: d.name, fill: d.fill });
      dispatch("done");
      dispatch("close");
    } catch (err) {
      error = failure($t("login.failed"), err);
    } finally {
      busy = false;
    }
  }
</script>

<BottomSheet
  title={title || $t("login.title")}
  on:close={() => dispatch("close")}
>
  {#if lead}<p class="muted lead">{lead}</p>{/if}
  <NostrKeySheet
    {start}
    {busy}
    back={false}
    on:login={(e) => void keyed(e.detail)}
  />
  {#if error}<p class="notice warn" role="alert">{error}</p>{/if}
</BottomSheet>

<style>
  .lead {
    font-size: 0.92rem;
    margin-bottom: 12px;
  }
</style>
