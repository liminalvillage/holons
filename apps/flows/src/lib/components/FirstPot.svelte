<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // Where everything starts when there is nothing yet: no Pot on this
  // device, or one nobody can read. One field — the name of the pot to
  // start; it becomes the root, and whoever starts it its first admin — and,
  // quietly under it, the two other ways in: a link somebody sent, or a key
  // from before. From there, pots and people are added on the pot itself;
  // nothing here is a separate kind of setup.
  import { goto } from "$app/navigation";
  import { HOLON_NAME_MAX, seatableParty } from "@holons/core/flows";
  import Icon from "./Icon.svelte";
  import StartSheet from "./StartSheet.svelte";
  import { currentUser } from "$lib/auth";
  import { awayFromHome, choosePot, openPot } from "$lib/graph";
  import { failure } from "$lib/format";
  import { t } from "$lib/i18n";
  import { showNotice } from "$lib/notice";
  import { sessionKeyPub } from "$lib/sessionKey";
  import { start } from "$lib/start";

  let name = "";
  let starting = false;
  let busy = false;
  let error = "";
  let linking = false;
  let link = "";
  let bad = false;
  let opening = false;

  /** With the key in hand the pot starts at once; without, the sheet makes one first. */
  async function create() {
    if (!name.trim() || busy) return;
    if (!$sessionKeyPub) {
      starting = true;
      return;
    }
    busy = true;
    error = "";
    try {
      const holon = await start({ name });
      showNotice($t("start.done", { name: name.trim() }));
      await goto(`/h/${encodeURIComponent(holon)}`);
    } catch (err) {
      error = failure($t("start.failed"), err);
    } finally {
      busy = false;
    }
  }

  /** The Pot a pasted link or id names: its `?pot=`, else the holon it opens. */
  function potFrom(raw: string): string | null {
    const s = raw.trim();
    const q = /[?&]pot=([^&#\s]+)/.exec(s);
    if (q) {
      try {
        return decodeURIComponent(q[1]);
      } catch {
        return q[1];
      }
    }
    const party = seatableParty(s);
    return party?.kind === "holon" ? party.id : null;
  }
  async function open() {
    const id = potFrom(link);
    bad = !id;
    if (!id) return;
    opening = true;
    try {
      // With no home Pot, or one nobody can read, the Pot named becomes
      // home. Looking at another Pot that turned out empty, it is only opened.
      await (awayFromHome() ? openPot(id) : choosePot(id));
      await goto("/");
    } finally {
      opening = false;
    }
  }
</script>

<section class="card first">
  <h2>{$t("first.title")}</h2>
  <p>{$t("first.lead")}</p>
  <form on:submit|preventDefault={create}>
    <label class="field">
      <span>{$t("start.name")}</span>
      <input
        bind:value={name}
        maxlength={HOLON_NAME_MAX}
        placeholder={$t("start.namePlaceholder")}
        autocomplete="off"
        enterkeyhint="go"
      />
    </label>
    {#if error}<p class="notice warn" role="alert">{error}</p>{/if}
    <button class="btn wide" type="submit" disabled={busy || !name.trim()}
      ><Icon name="plus" />{busy
        ? $t("start.starting")
        : $t("start.go")}</button
    >
  </form>

  <div class="other">
    {#if linking}
      <form on:submit|preventDefault={open}>
        <label class="field">
          <span>{$t("first.open")}</span>
          <!-- svelte-ignore a11y_autofocus -->
          <input
            bind:value={link}
            on:input={() => (bad = false)}
            placeholder={$t("first.openHint")}
            autocomplete="off"
            spellcheck="false"
            autofocus
          />
        </label>
        {#if bad}<p class="notice warn" role="alert">{$t("first.bad")}</p>{/if}
        <button
          class="btn quiet wide"
          type="submit"
          disabled={opening || !link.trim()}
          ><Icon name="link" />{$t("first.go")}</button
        >
      </form>
    {:else}
      <button class="quiet-link" on:click={() => (linking = true)}
        ><Icon name="link" />{$t("first.haveLink")}</button
      >
    {/if}
    {#if !$currentUser}
      <a class="quiet-link" href="/me"
        ><Icon name="key" />{$t("first.haveKey")}</a
      >
    {/if}
  </div>
</section>

{#if starting}
  <StartSheet
    {name}
    on:close={() => (starting = false)}
    on:started={(e) => {
      starting = false;
      void goto(`/h/${encodeURIComponent(e.detail)}`);
    }}
  />
{/if}

<style>
  .first {
    display: grid;
    gap: 12px;
    max-width: 30rem;
    margin: 0 auto;
    padding: 22px 18px;
    text-align: left;
    color: var(--ink);
  }
  h2 {
    margin: 0;
    font-size: 1.4rem;
    line-height: 1.2;
    letter-spacing: -0.01em;
  }
  p {
    margin: 0;
    color: var(--ink-soft);
    font-size: 0.95rem;
    line-height: 1.45;
  }
  form {
    display: grid;
    gap: 10px;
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
    padding: 0 14px;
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
  .other {
    display: grid;
    gap: 2px;
    padding-top: 8px;
    border-top: 1px solid var(--line);
  }
  .quiet-link {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    width: fit-content;
    min-height: 44px;
    font: inherit;
    font-size: 0.92rem;
    font-weight: 700;
    color: var(--teal-ink);
    text-decoration: none;
  }
</style>
