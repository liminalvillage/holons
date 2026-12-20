<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // How a steward brings others in: one link to send, the same shape and
  // the same words for every pot on every admin's device. It opens the
  // pot's page — on "Ask to join" while it takes requests — and is also
  // what the admins of a pot that should seat it paste into their split.
  // The link always carries the Pot the pot is in (`pot=`), so whoever
  // follows it sees the pot inside that map. Which Pot that is, is core's
  // answer (`potAbove`: up through whoever seats it, to the top) and not
  // this device's — so two admins send the same link, wherever their own
  // map happens to begin. It is asked quietly: for the moment it is not
  // known the link stands without it, and settles.
  import Icon from "./Icon.svelte";
  import { index } from "$lib/graph";
  import { potOf, potOfKnown } from "$lib/invite";
  import { t } from "$lib/i18n";
  import { showNotice } from "$lib/notice";

  export let holon: string;
  export let name: string;
  /** It takes requests to join: its link then opens on asking. */
  export let taking = true;

  /** The Pot `holon` is in, once known: itself when nothing seats it. */
  let pot = "";
  let askedFor = "";
  $: if (holon !== askedFor) {
    askedFor = holon;
    pot = potOfKnown(holon);
  }
  // Asked again when the map changes: a seat written since may have put it in one.
  $: void settle(holon, $index);
  async function settle(id: string, _map: unknown) {
    const found = await potOf(id);
    if (id === holon) pot = found;
  }

  $: origin = typeof location === "undefined" ? "" : location.origin;
  $: query = [
    pot && pot !== holon ? `pot=${encodeURIComponent(pot)}` : "",
    taking ? "ask=1" : "",
  ]
    .filter(Boolean)
    .join("&");
  $: href = `${origin}/h/${encodeURIComponent(holon)}${query ? `?${query}` : ""}`;
  const canShare = typeof navigator !== "undefined" && !!navigator.share;

  async function copy() {
    try {
      await navigator.clipboard.writeText(href);
      showNotice($t("invite.copied"));
    } catch {
      showNotice($t("invite.copyFailed"));
    }
  }
  async function share() {
    try {
      await navigator.share({ title: name, url: href });
    } catch {
      /* dismissed */
    }
  }
</script>

<h2 class="section-title">{$t("invite.title")}</h2>
<section class="card invite">
  <p>
    {taking
      ? $t("invite.joinLead", { name })
      : $t("invite.holonLead", { name })}
  </p>
  <code>{href}</code>
  <div class="acts">
    <button class="btn small" on:click={copy}
      ><Icon name="copy" />{$t("invite.copy")}</button
    >
    {#if canShare}
      <button class="btn quiet small" on:click={share}
        ><Icon name="share" />{$t("invite.share")}</button
      >
    {/if}
  </div>
  {#if taking}
    <p class="also">{$t("invite.alsoFunders", { name })}</p>
  {/if}
</section>

<style>
  .invite {
    display: grid;
    gap: 10px;
  }
  p {
    margin: 0;
    font-size: 0.92rem;
    color: var(--ink-soft);
  }
  .also {
    font-size: 0.82rem;
    color: var(--muted);
  }
  code {
    display: block;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--paper-deep);
    font-size: 0.8rem;
    overflow-wrap: anywhere;
    user-select: all;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .small {
    min-height: 40px;
    padding: 0 14px;
    font-size: 0.86rem;
  }
</style>
