<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // Settings → Website: the holon as a public website (@holons/core/site).
  // Publishing sets `settings.site.url`, which is what makes this deploy
  // serve the holon's page at /s/<holon>; the address may then be changed to
  // a website of the organization's own that embeds it. Also its group chat
  // and the meeting place it shows itself at. Only an ambassador's word
  // counts (a guarded settings field; capability `settings.guarded`).
  import Icon from "./Icon.svelte";
  import { may, whyNot } from "@holons/core/holosphere";
  import { normalizeSiteSettings, type SiteSettings } from "@holons/core/site";
  import { holonId, standing, showNotice } from "$lib/stores";
  import { nameFor } from "$lib/names";
  import { hostedEmbed, loadWebsite, saveWebsite } from "$lib/website";
  import { t, tr } from "$lib/i18n";

  $: canEdit = !!$standing && may($standing, "settings.guarded");
  $: editNote = $standing ? whyNot($standing, "settings.guarded") : null;

  let site: SiteSettings = {};
  let loadedFor: string | null = null;
  let busy = false;
  /** What the inputs hold until they are committed. */
  let draft = { url: "", chat: "", meeting: "" };
  let copied = false;

  function show(s: SiteSettings): void {
    site = s;
    draft = { url: s.url ?? "", chat: s.chat ?? "", meeting: s.meeting ?? "" };
  }

  async function load(holon: string | null): Promise<void> {
    loadedFor = holon;
    site = {};
    if (!holon) return;
    try {
      const s = await loadWebsite(holon);
      if (loadedFor !== holon) return;
      show(s);
    } catch (err) {
      console.warn("[kiosk] website settings read failed", err);
    }
  }
  $: void load($holonId);

  $: embed = $holonId ? hostedEmbed($holonId) : null;
  $: published = !!site.url;

  async function save(patch: SiteSettings, done: string): Promise<void> {
    if (!$holonId || busy) return;
    busy = true;
    try {
      show(await saveWebsite($holonId, patch));
      showNotice(done);
    } catch {
      showNotice(tr("website.saveFailed"));
    } finally {
      busy = false;
    }
  }

  function publish(): void {
    if (embed) void save({ url: embed.page }, tr("website.published"));
  }
  function unpublish(): void {
    void save({ url: "" }, tr("website.unpublished"));
  }

  /** Each field's rule, said when core would refuse the value. */
  const RULE = {
    url: "website.urlRule",
    chat: "website.chatRule",
    meeting: "website.meetingRule",
  } as const;

  /** Save a field's draft. The address is cleared by Stop publishing, never by emptying it. */
  function commit(field: keyof typeof draft): void {
    const v = draft[field].trim();
    if (v === (site[field] ?? "")) return;
    if (!v && field === "url") {
      draft.url = site.url ?? "";
      return;
    }
    if (v && !normalizeSiteSettings({ site: { [field]: v } })[field]) {
      showNotice(tr(RULE[field]));
      return;
    }
    void save({ [field]: v }, tr("common.saved"));
  }
  function blurOnEnter(e: KeyboardEvent): void {
    if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
  }

  async function copySnippet(): Promise<void> {
    if (!embed) return;
    try {
      await navigator.clipboard.writeText(embed.snippet);
      copied = true;
      setTimeout(() => (copied = false), 2000);
    } catch {
      showNotice(tr("website.copyFailed"));
    }
  }
</script>

{#if $holonId}
  <h4 class="group">{$t("website.title")}</h4>

  <div class="field">
    {$t("website.publicSite")}
    <span class="sub"
      >{published
        ? $t("website.publishedSub")
        : $t("website.unpublishedSub")}</span
    >
    {#if published && embed}
      <a class="open" href={embed.page} target="_blank" rel="noopener"
        ><Icon name="link" /> {embed.page}</a
      >
    {/if}
    {#if canEdit}
      <div class="row">
        {#if published}
          <button
            type="button"
            class="ghost"
            disabled={busy}
            on:click={unpublish}>{$t("website.unpublish")}</button
          >
        {:else}
          <button
            type="button"
            class="primary"
            disabled={busy}
            on:click={publish}>{$t("website.publish")}</button
          >
        {/if}
      </div>
    {:else if editNote}
      <p class="note">{$t("website.onlyAmbassadors")}</p>
    {/if}
  </div>

  {#if published}
    <label class="field"
      >{$t("website.address")}
      <span class="sub">{$t("website.addressSub")}</span>
      <input
        type="text"
        inputmode="url"
        bind:value={draft.url}
        placeholder="https://"
        autocomplete="off"
        disabled={!canEdit || busy}
        on:blur={() => commit("url")}
        on:keydown={blurOnEnter}
      />
    </label>

    {#if embed}
      <div class="field">
        {$t("website.embed")}
        <span class="sub">{$t("website.embedSub")}</span>
        <textarea class="snippet" readonly rows="7" value={embed.snippet}
        ></textarea>
        <div class="row">
          <button type="button" class="ghost" on:click={copySnippet}
            >{copied ? $t("website.copied") : $t("website.copy")}</button
          >
        </div>
      </div>
    {/if}
  {/if}

  <label class="field"
    >{$t("website.chat")}
    <span class="sub">{$t("website.chatSub")}</span>
    <input
      type="text"
      inputmode="url"
      bind:value={draft.chat}
      placeholder="https://t.me/+…"
      autocomplete="off"
      disabled={!canEdit || busy}
      on:blur={() => commit("chat")}
      on:keydown={blurOnEnter}
    />
  </label>

  <label class="field"
    >{$t("website.meeting")}
    <span class="sub">{$t("website.meetingSub")}</span>
    <input
      type="text"
      bind:value={draft.meeting}
      placeholder="winter-fair"
      autocomplete="off"
      disabled={!canEdit || busy}
      on:blur={() => commit("meeting")}
      on:keydown={blurOnEnter}
    />
  </label>

  <div class="field">
    {$t("website.answers")}
    <span class="sub"
      >{site.agent
        ? $t("website.answeredBy", { name: nameFor(site.agent) })
        : $t("website.nobodyAnswers")}</span
    >
  </div>
{/if}

<style>
  .group {
    margin: 1.6rem 0 -0.2rem;
    padding-bottom: 0.35rem;
    border-bottom: 1.5px solid var(--line);
    text-align: left;
    font-size: 0.72rem;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    color: var(--teal-ink);
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    margin-top: 1rem;
    text-align: left;
    font-size: 0.78rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--ink-soft);
  }
  .field > :not(.sub) {
    text-transform: none;
    letter-spacing: 0;
  }
  .sub {
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0;
    color: var(--ink-soft);
  }
  .note {
    margin: 0.2rem 0 0;
    font-weight: 400;
    font-size: 0.88rem;
    color: var(--ink-soft);
  }
  .row {
    display: flex;
    gap: 0.5rem;
    margin-top: 0.35rem;
  }
  .open {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-height: 44px;
    font-weight: 600;
    font-size: 0.92rem;
    color: var(--teal-ink);
    word-break: break-all;
  }
  input[type="text"],
  .snippet {
    display: block;
    width: 100%;
    margin-top: 0.35rem;
    padding: 0.7rem 0.8rem;
    font-size: 1rem;
    font-family: inherit;
    color: var(--ink);
    background: var(--card);
    border: 1.5px solid var(--line);
    border-radius: 12px;
  }
  .snippet {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.78rem;
    resize: vertical;
  }
  input[type="text"]:focus,
  .snippet:focus {
    outline: none;
    border-color: var(--teal);
  }
  button {
    min-height: 44px;
    padding: 0 1rem;
    border-radius: 12px;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  button.primary {
    background: var(--teal);
    color: var(--on-teal);
    border: none;
  }
  button.ghost {
    background: var(--glass);
    color: var(--ink);
    border: 1.5px solid var(--line);
  }
  button:disabled {
    opacity: 0.6;
    cursor: default;
  }
</style>
