<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  // Bring-your-own Nostr key: create a fresh one (the way in for someone
  // new: a name, the key to copy, and a PIN that keeps it on this device),
  // or paste an nsec (or hex). Emits `login` with a ProviderLogin, plus the
  // PIN to seal it under and the person's name. Everyone has one: a new key
  // is not made without it, and a key brought in is asked what it has
  // published — found, it is used without a word; not found, it is asked
  // for here (`fill`: published only if the key really has none).
  // (Kiosk-styled port of the web app's NostrKeySheet.)
  import { createEventDispatcher, onMount } from "svelte";
  import { isPin } from "@holons/core/auth";
  import {
    importNostrKey,
    generateNostrKey,
    previewNostrKey,
  } from "$lib/login/nostrKey";
  import type { ProviderLogin } from "$lib/login/types";
  import type { KeyLoginOptions } from "$lib/auth";
  import { lookupName } from "$lib/names";
  import { noteKeyBackedUp } from "$lib/rememberKey";
  import { t } from "$lib/i18n";

  /** The tab to open on; unset: "create", unless this device held a key before. */
  export let start: "import" | "create" | undefined = undefined;
  /** The way back out, when the sheet is not already inside something closable. */
  export let back = true;
  /** The caller is working on the login just emitted. */
  export let busy = false;
  /** What the Continue button says (default: "Continue"). */
  export let go = "";

  const dispatch = createEventDispatcher<{
    login: ProviderLogin & KeyLoginOptions;
    back: void;
  }>();

  const HAD_KEY = "flows_had_key";
  type Tab = "import" | "create";
  let tab: Tab = "create";
  onMount(() => {
    let had = false;
    try {
      had = localStorage.getItem(HAD_KEY) === "1";
    } catch {
      /* private mode: a newcomer, as far as this device knows */
    }
    if ((start ?? (had ? "import" : "create")) === "import") tab = "import";
    else selectCreate();
  });
  function noteHad() {
    try {
      localStorage.setItem(HAD_KEY, "1");
    } catch {
      /* private mode */
    }
  }

  // Staying signed in: the key sealed on this device under a PIN.
  let stay = true;
  let pin = "";
  $: pinOk = !stay || isPin(pin);
  const extras = (): KeyLoginOptions => ({
    ...(stay && isPin(pin) ? { pin } : {}),
    ...(name.trim() ? { name: name.trim() } : {}),
  });

  // What the pasted key's holder has published as their name.
  let lookedUp = "";
  let looking = false;
  let found = "";
  async function lookUp(pubkey: string) {
    lookedUp = pubkey;
    looking = true;
    found = "";
    const name = await lookupName(pubkey);
    if (lookedUp !== pubkey) return;
    found = name;
    looking = false;
  }

  // Import
  let input = "";
  let showInput = false;
  $: preview = input.trim() ? previewNostrKey(input) : null;
  $: importInvalid = input.trim().length > 0 && !preview;
  $: if (preview && preview.publicKey !== lookedUp)
    void lookUp(preview.publicKey);
  $: if (!preview && lookedUp) {
    lookedUp = "";
    looking = false;
    found = "";
  }
  /** The key has published no name: its holder gives one before going on. */
  $: nameAsked = !!preview && !looking && !found;
  $: importReady =
    !!preview && pinOk && !looking && (!nameAsked || !!name.trim());
  function submitImport() {
    if (!preview || !importReady || busy) return;
    try {
      const login = importNostrKey(input);
      // Brought in from a copy: there is one.
      noteKeyBackedUp(login.publicKey);
      noteHad();
      dispatch("login", {
        ...login,
        ...extras(),
        name: found || name.trim(),
        fill: true,
      });
    } catch (e) {
      error = (e as Error).message;
    }
  }

  // Create
  let fresh: ReturnType<typeof generateNostrKey> | null = null;
  let name = "";
  let copied = false;
  let error = "";
  function selectCreate() {
    tab = "create";
    error = "";
    if (!fresh) fresh = generateNostrKey();
  }
  async function copyNsec() {
    if (!fresh) return;
    try {
      await navigator.clipboard.writeText(fresh.nsec);
      noteKeyBackedUp(fresh.publicKey);
      copied = true;
      setTimeout(() => (copied = false), 1800);
    } catch {
      error = $t("login.copyFailed");
    }
  }
  function submitCreate() {
    if (!fresh || !pinOk || !name.trim() || busy) return;
    noteHad();
    dispatch("login", { ...fresh, ...extras() });
  }
</script>

<div class="sheet">
  <div class="head">
    {#if back}
      <button
        class="back"
        on:click={() => dispatch("back")}
        aria-label={$t("nav.back")}
      >
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          aria-hidden="true"><path d="M12 4l-6 6 6 6" /></svg
        >
      </button>
    {/if}
    <div class="tabs" role="tablist">
      <button
        role="tab"
        aria-selected={tab === "create"}
        class:active={tab === "create"}
        on:click={selectCreate}>{$t("login.createTab")}</button
      >
      <button
        role="tab"
        aria-selected={tab === "import"}
        class:active={tab === "import"}
        on:click={() => {
          tab = "import";
          error = "";
        }}>{$t("login.importTab")}</button
      >
    </div>
  </div>

  {#if tab === "import"}
    <form class="pane" on:submit|preventDefault={submitImport}>
      <label class="field">
        <span class="field__label">{$t("login.keyField")}</span>
        <span class="field__row">
          {#if showInput}
            <input
              type="text"
              bind:value={input}
              placeholder="nsec1…"
              autocomplete="off"
              spellcheck="false"
            />
          {:else}
            <input
              type="password"
              bind:value={input}
              placeholder="nsec1…"
              autocomplete="off"
            />
          {/if}
          <button
            type="button"
            class="eye"
            on:click={() => (showInput = !showInput)}
          >
            {showInput ? $t("login.hide") : $t("login.show")}
          </button>
        </span>
      </label>
      {#if preview}
        <p class="preview" aria-live="polite">
          {#if found}
            {$t("login.signsInAsName", { name: found })}
          {:else}
            {$t("login.signsInAs", {
              npub: `${preview.npub.slice(0, 12)}…${preview.npub.slice(-6)}`,
            })}
            {#if looking}<span class="note">{$t("login.lookingUp")}</span>{/if}
          {/if}
        </p>
        {#if nameAsked}
          <label class="field">
            <span class="field__label">{$t("login.nameField")}</span>
            <input
              type="text"
              bind:value={name}
              maxlength="60"
              placeholder={$t("login.namePlaceholder")}
              autocomplete="name"
              required
            />
            <span class="note">{$t("login.nameNeeded")}</span>
          </label>
        {/if}
      {:else if importInvalid}
        <p class="preview bad">{$t("login.invalidKey")}</p>
      {/if}
      <label class="check">
        <input type="checkbox" bind:checked={stay} />
        <span>{$t("login.stay")}</span>
      </label>
      {#if stay}
        <label class="field">
          <span class="field__label">{$t("login.pinInline")}</span>
          <input
            class="pin"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            maxlength="12"
            bind:value={pin}
          />
          <span class="note">{$t("login.pinInlineHint")}</span>
        </label>
      {:else}
        <p class="note">{$t("login.keyStays")}</p>
      {/if}
      <button class="primary" type="submit" disabled={!importReady || busy}
        >{busy ? $t("login.working") : go || $t("login.continue")}</button
      >
    </form>
  {:else if fresh}
    <form class="pane" on:submit|preventDefault={submitCreate}>
      <label class="field">
        <span class="field__label">{$t("login.nameField")}</span>
        <input
          type="text"
          bind:value={name}
          maxlength="60"
          placeholder={$t("login.namePlaceholder")}
          autocomplete="name"
          required
        />
        <span class="note">{$t("login.nameHint")}</span>
      </label>
      <div class="field">
        <span class="field__label">{$t("login.yourKey")}</span>
        <div class="keybox">
          <code>{fresh.nsec}</code>
          <button type="button" class="copy" on:click={copyNsec}
            >{copied ? $t("login.copied") : $t("login.copy")}</button
          >
        </div>
        <span class="note">{$t("login.saveWarn")}</span>
      </div>
      <label class="check">
        <input type="checkbox" bind:checked={stay} />
        <span>{$t("login.stay")}</span>
      </label>
      {#if stay}
        <label class="field">
          <span class="field__label">{$t("login.pinInline")}</span>
          <input
            class="pin"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            maxlength="12"
            bind:value={pin}
          />
          <span class="note">{$t("login.pinInlineHint")}</span>
        </label>
      {/if}
      <button
        class="primary"
        type="submit"
        disabled={!pinOk || !name.trim() || busy}
        >{busy ? $t("login.working") : go || $t("login.continue")}</button
      >
    </form>
  {/if}

  {#if error}
    <p class="error" role="alert">{error}</p>
  {/if}
</div>

<style>
  .sheet {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    text-align: left;
    max-width: 24rem;
    margin: 0 auto;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .pane {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .back {
    display: inline-flex;
    flex: 0 0 auto;
    width: 44px;
    height: 44px;
    align-items: center;
    justify-content: center;
    border-radius: 12px;
    background: var(--paper-deep);
    color: var(--ink);
  }
  .back svg {
    width: 1rem;
    height: 1rem;
  }
  .tabs {
    flex: 1 1 auto;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px;
    padding: 4px;
    border-radius: 14px;
    background: var(--paper-deep);
  }
  .tabs button {
    min-height: 44px;
    padding: 0 0.9rem;
    border-radius: 11px;
    font-weight: 700;
    font-size: 0.9rem;
    color: var(--ink-soft);
    background: transparent;
  }
  .tabs button.active {
    background: var(--card);
    color: var(--ink);
    box-shadow: var(--shadow-soft);
  }
  .field__label {
    display: block;
    font-size: 0.85rem;
    font-weight: 700;
    color: var(--ink-soft);
    margin-bottom: 0.3rem;
  }
  .field__row {
    display: flex;
    gap: 0.4rem;
  }
  .field {
    display: block;
  }
  .field > .note {
    display: block;
    margin-top: 0.3rem;
  }
  .field input {
    width: 100%;
    flex: 1;
    min-width: 0;
    min-height: 48px;
    padding: 0 0.8rem;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--paper);
    color: var(--ink);
    font: inherit;
    font-size: 16px;
  }
  .field input.pin {
    max-width: 12rem;
    letter-spacing: 0.2em;
    font-variant-numeric: tabular-nums;
  }
  .eye {
    min-height: 48px;
    padding: 0 0.8rem;
    border-radius: 12px;
    background: var(--paper-deep);
    color: var(--ink);
    font-weight: 700;
    font-size: 0.85rem;
  }
  .preview {
    margin: 0;
    font-size: 0.85rem;
    color: var(--teal-ink);
  }
  .preview.bad {
    color: var(--danger);
  }
  .note {
    margin: 0;
    font-size: 0.8rem;
    color: var(--muted);
  }
  .keybox {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.6rem 0.7rem;
    border-radius: 12px;
    border: 1px dashed var(--line);
    background: var(--paper);
  }
  .keybox code {
    flex: 1;
    font-size: 0.78rem;
    word-break: break-all;
    color: var(--ink);
  }
  .copy {
    min-height: 40px;
    padding: 0 0.8rem;
    border-radius: 10px;
    background: var(--paper-deep);
    color: var(--ink);
    font-weight: 700;
    font-size: 0.85rem;
    flex: 0 0 auto;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-height: 44px;
    font-size: 0.95rem;
    font-weight: 600;
    color: var(--ink);
  }
  .check input {
    width: 1.35rem;
    height: 1.35rem;
    accent-color: var(--teal);
  }
  .primary {
    min-height: 48px;
    border-radius: 14px;
    font-weight: 700;
    color: var(--on-teal);
    background: var(--teal);
  }
  .primary:disabled {
    opacity: 0.5;
  }
  .primary:active {
    transform: scale(0.98);
  }
  .error {
    margin: 0;
    font-size: 0.85rem;
    color: var(--danger);
  }
</style>
