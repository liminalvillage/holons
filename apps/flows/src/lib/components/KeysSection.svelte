<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // Who holds a holon's keys, for its admins to change. Admins decide its
  // split together — more than half must say yes (core's split proposals) —
  // and answer its applications; members can be seated on its rings. Keys
  // are seated and unseated on the holon's signed members log
  // (`addHolonMember` / `removeHolonMember`); an admin cannot remove
  // themselves, so a holon is never left without one by accident. Adding
  // an admin and removing anyone change who decides: each is said back in
  // a sheet, with what it does to the rule, before it is done.
  import { seatableParty, splitQuorum } from "@holons/core/flows";
  import type { Role } from "@holons/core/protocol";
  import { isPlaceholderName, shortId } from "@holons/core/identity";
  import { learnNames, personNames } from "$lib/names";
  import { createEventDispatcher } from "svelte";
  import BottomSheet from "./BottomSheet.svelte";
  import Icon from "./Icon.svelte";
  import { currentUser, displayName } from "$lib/auth";
  import { failure } from "$lib/format";
  import { labelOf } from "$lib/graph";
  import { t } from "$lib/i18n";
  import { showNotice } from "$lib/notice";
  import { sessionKeyPub } from "$lib/sessionKey";
  import { holonKeys, seatKey, unseatKey, type HolonKey } from "$lib/start";

  export let holon: string;

  /** The keys changed: how many must agree to a split change may have, too. */
  const dispatch = createEventDispatcher<{ changed: void }>();

  let keys: HolonKey[] = [];
  let reading = true;
  let input = "";
  let busy = false;
  let error = "";

  async function read() {
    reading = true;
    keys = await holonKeys(holon);
    reading = false;
  }
  let readFor = "";
  $: if (holon !== readFor) {
    readFor = holon;
    void read();
  }

  $: admins = keys.filter((k) => k.role === "admin").length;
  $: party = seatableParty(input);
  $: valid = !!party && /^[0-9a-f]{64}$/.test(party.id);
  $: bad = !!input.trim() && !valid;
  $: void learnNames(keys.map((k) => k.key));
  $: nameOf = (key: string) => {
    // Oneself, by the name on one's own page.
    if (key === $sessionKeyPub && $currentUser)
      return displayName($currentUser);
    const label = labelOf(key);
    return label && !isPlaceholderName(label, key)
      ? label
      : $personNames[key.toLowerCase()] || shortId(key);
  };

  /** The field to add someone is folded away until it is asked for. */
  let adding = false;
  /** What waits on a yes: another admin, or someone's removal. */
  let confirming:
    | { kind: "add"; key: string }
    | { kind: "remove"; key: HolonKey }
    | null = null;

  async function add(role: Role, sure = false) {
    if (!valid || !party) return;
    // Another admin changes the rule: say so before it is done.
    if (role === "admin" && !sure) {
      confirming = { kind: "add", key: party.id };
      void learnNames([party.id]);
      return;
    }
    confirming = null;
    busy = true;
    error = "";
    try {
      await seatKey(holon, party.id, role);
      input = "";
      adding = false;
      showNotice($t("keys.added"));
      await read();
      dispatch("changed");
    } catch (err) {
      error = failure($t("keys.failed"), err);
    } finally {
      busy = false;
    }
  }

  async function remove(k: HolonKey) {
    confirming = null;
    busy = true;
    error = "";
    try {
      await unseatKey(holon, k.key);
      showNotice($t("keys.removed"));
      await read();
      dispatch("changed");
    } catch (err) {
      error = failure($t("keys.failed"), err);
    } finally {
      busy = false;
    }
  }
</script>

<h2 class="section-title">{$t("keys.title")}</h2>
<section class="card keys">
  <p class="muted lead">
    {admins > 1
      ? $t("keys.leadMany", { n: splitQuorum(admins), of: admins })
      : $t("keys.leadOne")}
  </p>
  {#if reading}
    <p class="muted">…</p>
  {:else if keys.length}
    <ul>
      {#each keys as k (k.key)}
        <li>
          <span class="who">
            <b>{nameOf(k.key)}</b>
            {#if k.key === $sessionKeyPub}<i>{$t("keys.you")}</i>{/if}
          </span>
          <span class="role {k.role}"
            >{k.role === "admin" ? $t("keys.admin") : $t("keys.member")}</span
          >
          {#if k.key !== $sessionKeyPub}
            <button
              class="x"
              disabled={busy}
              aria-label={$t("keys.remove", { name: nameOf(k.key) })}
              on:click={() => (confirming = { kind: "remove", key: k })}
              ><Icon name="close" /></button
            >
          {/if}
        </li>
      {/each}
    </ul>
  {:else}
    <p class="muted">{$t("keys.none")}</p>
  {/if}

  <details class="adder" bind:open={adding}>
    <summary
      ><Icon name="plus" />{$t("keys.addOpen")}<span class="chev"
        ><Icon name="chevron-down" /></span
      ></summary
    >
    <form on:submit|preventDefault={() => add("admin")}>
      <label class="field">
        <span>{$t("keys.add")}</span>
        <input
          bind:value={input}
          placeholder="npub1…"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          aria-invalid={bad}
        />
      </label>
      {#if bad}<p class="notice warn">{$t("keys.bad")}</p>{/if}
      {#if error}<p class="notice warn" role="alert">{error}</p>{/if}
      <div class="row">
        <button class="btn" type="submit" disabled={busy || !valid}
          >{$t("keys.asAdmin")}</button
        >
        <button
          class="btn quiet"
          type="button"
          disabled={busy || !valid}
          on:click={() => add("member")}>{$t("keys.asMember")}</button
        >
      </div>
    </form>
  </details>
</section>

{#if confirming?.kind === "add"}
  <BottomSheet
    title={$t("keys.confirmAdminTitle")}
    on:close={() => (confirming = null)}
  >
    <p class="sure">
      {$t("keys.confirmAdmin", {
        name: nameOf(confirming.key),
        n: splitQuorum(admins + 1),
        of: admins + 1,
      })}
    </p>
    <div class="row">
      <button class="btn quiet" on:click={() => (confirming = null)}
        >{$t("nav.back")}</button
      >
      <button
        class="btn grow"
        disabled={busy}
        on:click={() => add("admin", true)}>{$t("keys.asAdmin")}</button
      >
    </div>
  </BottomSheet>
{:else if confirming?.kind === "remove"}
  {@const k = confirming.key}
  <BottomSheet
    title={$t("keys.confirmRemoveTitle", { name: nameOf(k.key) })}
    on:close={() => (confirming = null)}
  >
    <p class="sure">
      {k.role !== "admin"
        ? $t("keys.confirmRemoveMember", { name: nameOf(k.key) })
        : admins > 2
          ? $t("keys.confirmRemoveAdmin", {
              name: nameOf(k.key),
              n: splitQuorum(admins - 1),
              of: admins - 1,
            })
          : $t("keys.confirmRemoveLast", { name: nameOf(k.key) })}
    </p>
    <div class="row">
      <button class="btn quiet" on:click={() => (confirming = null)}
        >{$t("nav.back")}</button
      >
      <button class="btn grow" disabled={busy} on:click={() => remove(k)}
        >{$t("keys.removeDo")}</button
      >
    </div>
  </BottomSheet>
{/if}

<style>
  .keys {
    display: grid;
    gap: 10px;
    padding: 16px;
  }
  .lead {
    font-size: 0.88rem;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
  }
  li {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
  }
  .who {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow-wrap: anywhere;
  }
  .who i {
    font-style: normal;
    font-size: 0.78rem;
    color: var(--muted);
  }
  .role {
    flex: 0 0 auto;
    font-size: 0.72rem;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--teal-wash);
    color: var(--teal-ink);
  }
  .role.member {
    background: var(--paper);
    color: var(--ink-soft);
  }
  .x {
    flex: 0 0 auto;
    width: 44px;
    height: 44px;
    display: inline-grid;
    place-items: center;
    border: 0;
    background: none;
    color: var(--ink-soft);
  }
  .field {
    display: grid;
    gap: 4px;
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
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
  }
  .grow {
    flex: 1 1 auto;
  }
  .sure {
    font-size: 0.95rem;
    line-height: 1.45;
    color: var(--ink-soft);
    margin: 0 0 6px;
  }
  .adder summary {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    list-style: none;
    cursor: pointer;
    font-weight: 700;
    font-size: 0.9rem;
    color: var(--teal-ink);
  }
  .adder summary::-webkit-details-marker {
    display: none;
  }
  .chev {
    display: inline-flex;
    color: var(--muted);
    transition: transform 0.15s;
  }
  .adder[open] .chev {
    transform: rotate(180deg);
  }
  .adder form {
    display: grid;
    gap: 8px;
    padding-top: 4px;
  }
</style>
