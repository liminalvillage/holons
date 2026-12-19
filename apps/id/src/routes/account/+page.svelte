<!--
SPDX-License-Identifier: AGPL-3.0-or-later
SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

A person's Holons ID. The key never appears in this page's HTML: "Save my
key" fetches it sealed to a key made in this tab, and opens it here.
-->
<script lang="ts">
  import KeySeal from "$lib/KeySeal.svelte";
  import SignIn from "$lib/SignIn.svelte";
  import { errorText, t } from "$lib/i18n";

  let { data, form } = $props();
  const lang = $derived(data.lang);
  const who = $derived("who" in data && data.who ? data.who.label || data.who.name || "" : "");

  let copied = $state("");
  async function copy(what: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copied = what;
      setTimeout(() => (copied === what ? (copied = "") : null), 1600);
    } catch {
      /* no clipboard: the text is on the page to select */
    }
  }

  // ── Bring a key ────────────────────────────────────────────────────────
  let nsec = $state("");
  let bringProblem = $state("");
  let brought = $state<{ pubkey: string; sealed: string } | null>(null);
  let bringForm = $state<HTMLFormElement | null>(null);

  async function sealBrought(e: SubmitEvent) {
    if (brought) return; // sealed: let the form post
    e.preventDefault();
    bringProblem = "";
    const vault = "vault" in data ? data.vault : null;
    try {
      const [{ sealAdoptedKey }, { nip19 }, { hexToBytes }] = await Promise.all([
        import("@holons/core/auth"),
        import("nostr-tools"),
        import("@noble/hashes/utils"),
      ]);
      const typed = nsec.trim();
      let secret: Uint8Array | null = null;
      if (/^[0-9a-f]{64}$/i.test(typed)) secret = hexToBytes(typed.toLowerCase());
      else {
        const decoded = nip19.decode(typed);
        if (decoded.type === "nsec") secret = decoded.data;
      }
      if (!secret || !vault) throw new Error("not a key");
      brought = sealAdoptedKey(secret, vault);
      secret.fill(0);
      nsec = "";
      await Promise.resolve();
      bringForm?.requestSubmit();
    } catch {
      bringProblem = t(lang, "new.badNsec");
    }
  }

  // ── Save my key ────────────────────────────────────────────────────────
  let secretHex = $state("");
  let saveProblem = $state("");
  let fetching = $state(false);
  let password = $state("");
  let again = $state("");
  let shown = $state(false);
  let nsecOut = $state("");

  async function getKey() {
    saveProblem = "";
    fetching = true;
    try {
      const [{ openReleasedKey, nsecOf }, { generateSecretKey, getPublicKey }] = await Promise.all([
        import("@holons/core/auth"),
        import("nostr-tools/pure"),
      ]);
      const client = generateSecretKey();
      const res = await fetch("/account/key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_pubkey: getPublicKey(client) }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const { pubkey, sealed } = await res.json();
      const opened = "pubkey" in data && pubkey === data.pubkey ? openReleasedKey({ sealed, pubkey, clientSecretKey: client }) : null;
      client.fill(0);
      if (!opened) throw new Error("did not open");
      secretHex = opened;
      nsecOut = nsecOf(opened);
    } catch {
      saveProblem = t(lang, "save.failed");
    } finally {
      fetching = false;
    }
  }

  async function download(e: SubmitEvent) {
    e.preventDefault();
    saveProblem = "";
    const { sealKeyBackup } = await import("@holons/core/auth");
    const backup = sealKeyBackup(secretHex, password, again);
    if (!backup.ok) {
      saveProblem = t(lang, backup.problem === "short" ? "save.short" : "save.mismatch");
      return;
    }
    const url = URL.createObjectURL(new Blob([backup.text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = backup.fileName;
    a.click();
    URL.revokeObjectURL(url);
    password = again = "";
  }
</script>

{#if data.step === "unavailable"}
  <h1>{t(lang, "unavailable.title")}</h1>
  <p class="lead">{t(lang, "unavailable.lead")}</p>
{:else if data.step === "suspended"}
  <h1>{t(lang, "suspended.title")}</h1>
  <p class="lead">{t(lang, "suspended.lead", { who })}</p>
  <form method="POST" action="?/signout"><button class="button">{t(lang, "out")}</button></form>
{:else if data.step === "signin" || data.step === "code" || data.step === "prove"}
  <SignIn
    {lang}
    step={data.step}
    title={data.step === "prove" ? t(lang, "prove.title") : t(lang, "signin.title", { app: data.service })}
    lead={data.step === "prove" ? t(lang, "prove.lead") : t(lang, "signin.lead")}
    methods={data.methods}
    sentTo={data.sentTo}
    hint={data.hint}
    returnTo="/account"
    {form}
  />
  {#if data.step === "prove"}
    <div class="row"><form method="POST" action="?/signout"><button class="plain">{t(lang, "out")}</button></form></div>
  {/if}
{:else if data.step === "new"}
  <h1>{t(lang, "new.title")}</h1>
  <p class="lead">{t(lang, "new.lead")}</p>
  {#if form?.error}<p class="problem" role="alert">{errorText(lang, form.error)}</p>{/if}
  <form method="POST" action="?/create"><button class="button go">{t(lang, "new.create")}</button></form>
  {#if data.vault}
    <details style="margin-top:1.25rem">
      <summary>{t(lang, "new.bring")}</summary>
      {#if bringProblem}<p class="problem" role="alert">{bringProblem}</p>{/if}
      <form method="POST" action="?/create" bind:this={bringForm} onsubmit={sealBrought}>
        <div class="field">
          <label for="nsec">{t(lang, "new.nsec")}</label>
          <!-- Never named: the secret itself is not a form field that posts. -->
          <input id="nsec" type="password" autocomplete="off" spellcheck="false" bind:value={nsec} aria-describedby="nsec-help" />
        </div>
        {#if brought}
          <input type="hidden" name="pubkey" value={brought.pubkey} />
          <input type="hidden" name="sealed" value={brought.sealed} />
        {/if}
        <button class="button">{t(lang, "new.use")}</button>
        <p id="nsec-help" class="note" style="margin-top:0.6rem">{t(lang, "new.nsecHelp")}</p>
      </form>
    </details>
  {/if}
  <div class="row"><form method="POST" action="?/signout"><button class="plain">{t(lang, "out")}</button></form></div>
{:else if data.step === "account"}
  <h1>{t(lang, "account.title")}</h1>
  <div class="who">
    <KeySeal pubkey={data.pubkey} size={72} title={t(lang, "key.title")} />
    <p>{t(lang, "account.signed", { who })}</p>
  </div>

  {#if data.added === "ok"}<p class="done" role="status" style="margin-top:1.5rem">{t(lang, "ways.added")}</p>{/if}
  {#if data.added === "taken"}<p class="problem" role="alert" style="margin-top:1.5rem">{t(lang, "ways.taken")}</p>{/if}
  {#if data.added === "stale"}<p class="problem" role="alert" style="margin-top:1.5rem">{t(lang, "ways.stale")}</p>{/if}
  {#if form?.error}<p class="problem" role="alert" style="margin-top:1.5rem">{errorText(lang, form.error)}</p>{/if}

  <section>
    <h2>{t(lang, "key.title")}</h2>
    <p class="note">{t(lang, "key.lead")}</p>
    <dl class="names">
      <div>
        <dt>{t(lang, "key.npub")}</dt>
        <dd>
          <code>{data.npub}</code>
          <button class="plain" type="button" onclick={() => copy("npub", data.npub)}>{copied === "npub" ? t(lang, "copied") : t(lang, "copy")}</button>
        </dd>
      </div>
      <div>
        <dt>{t(lang, "key.did")}</dt>
        <dd>
          <code>{data.did}</code>
          <button class="plain" type="button" onclick={() => copy("did", data.did)}>{copied === "did" ? t(lang, "copied") : t(lang, "copy")}</button>
        </dd>
      </div>
    </dl>
  </section>

  <section>
    <h2>{t(lang, "ways.title")}</h2>
    <p class="note">{t(lang, "ways.lead")}</p>
    <ul class="ways">
      {#each data.signIns as s}
        <li>
          <span>
            {s.label}
            {#if s.current}<small>{t(lang, "ways.now")}</small>{/if}
          </span>
          {#if data.recent && !s.current && data.signIns.length > 1}
            <form method="POST" action="?/remove">
              <input type="hidden" name="signIn" value={s.signIn} />
              <button class="plain stop">{t(lang, "ways.remove")}</button>
            </form>
          {/if}
        </li>
      {/each}
    </ul>
    {#if !data.recent}
      <p class="note">{t(lang, "recent.need")}</p>
      <form method="POST" action="?/again"><button class="button">{t(lang, "recent.go")}</button></form>
    {:else if data.adding}
      <p class="note">{t(lang, "code.lead", { email: data.adding })}</p>
      {#if form?.addError}<p class="problem" role="alert">{errorText(lang, form.addError, { left: form.left })}</p>{/if}
      <form method="POST" action="?/addCode">
        <div class="field">
          <label for="add-code">{t(lang, "code.label")}</label>
          <input id="add-code" class="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="9" required />
        </div>
        <button class="button go">{t(lang, "code.confirm")}</button>
      </form>
      <div class="row"><form method="POST" action="?/addBack"><button class="plain">{t(lang, "code.back")}</button></form></div>
    {:else}
      <div class="stack">
        {#if data.methods.email}
          <details>
            <summary>{t(lang, "ways.addEmail")}</summary>
            {#if form?.addError}<p class="problem" role="alert">{errorText(lang, form.addError)}</p>{/if}
            <form method="POST" action="?/addEmail">
              <div class="field">
                <label for="add-email">{t(lang, "email.label")}</label>
                <input id="add-email" name="email" type="email" autocomplete="email" autocapitalize="off" spellcheck="false" required value={form?.addEmail ?? ""} />
              </div>
              <button class="button">{t(lang, "prove.go")}</button>
            </form>
          </details>
        {/if}
        {#each data.methods.providers as p}
          <form method="POST" action="/oidc/{p.id}/login"><button class="plain">{t(lang, "ways.add", { name: p.label })}</button></form>
        {/each}
        {#if data.methods.telegram}
          <form method="POST" action="/telegram/login"><button class="plain">{t(lang, "ways.add", { name: "Telegram" })}</button></form>
        {/if}
        {#each data.methods.chats as c}
          <form method="POST" action="/chat/{c.id}/start"><button class="plain">{t(lang, "ways.add", { name: c.label })}</button></form>
        {/each}
      </div>
    {/if}
  </section>

  <section>
    <h2>{t(lang, "save.title")}</h2>
    <p class="note">{t(lang, "save.lead")}</p>
    {#if saveProblem}<p class="problem" role="alert">{saveProblem}</p>{/if}
    {#if !data.recent}
      <p class="note">{t(lang, "recent.need")}</p>
    {:else if !secretHex}
      <button class="button" type="button" onclick={getKey} disabled={fetching}>{t(lang, "save.go")}</button>
    {:else}
      <p class="note">{t(lang, "save.warn")}</p>
      <form onsubmit={download}>
        <div class="field">
          <label for="pw">{t(lang, "save.password")}</label>
          <input id="pw" type="password" autocomplete="new-password" bind:value={password} required />
        </div>
        <div class="field">
          <label for="pw2">{t(lang, "save.again")}</label>
          <input id="pw2" type="password" autocomplete="new-password" bind:value={again} required />
        </div>
        <button class="button go">{t(lang, "save.download")}</button>
      </form>
      <div class="row">
        <button class="plain" type="button" onclick={() => (shown = !shown)}>{shown ? t(lang, "save.hide") : t(lang, "save.show")}</button>
        {#if shown}<button class="plain" type="button" onclick={() => copy("nsec", nsecOut)}>{copied === "nsec" ? t(lang, "copied") : t(lang, "copy")}</button>{/if}
      </div>
      {#if shown}<p class="secret">{nsecOut}</p>{/if}
    {/if}
  </section>

  <section>
    <div class="stack">
      <form method="POST" action="?/signout"><button class="button">{t(lang, "out")}</button></form>
      <form method="POST" action="?/signoutAll"><button class="plain stop">{t(lang, "outAll")}</button></form>
    </div>
    <p class="note">{t(lang, "outAll.help")}</p>
  </section>
{/if}
