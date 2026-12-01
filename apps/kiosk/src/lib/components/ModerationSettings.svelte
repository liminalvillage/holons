<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // Settings → Safety: the people this person blocked (with Unblock), the
  // reports filed in the shown holon (answered by its ambassadors), and how
  // to reach us. What each answer does is core's (@holons/core/moderation);
  // who may answer is the capability table (`moderation`).
  import Icon from "./Icon.svelte";
  import { onDestroy } from "svelte";
  import { may, whyNot } from "@holons/core/holosphere";
  import {
    blockedPeople,
    listReports,
    resolveReport,
    type ReportAction,
    type ReportRecord,
  } from "@holons/core/moderation";
  import { holonId, standing, showNotice } from "$lib/stores";
  import { currentUser } from "$lib/auth";
  import { nameFor } from "$lib/names";
  import { getHolosphere } from "$lib/holosphere";
  import { sessionSigner } from "$lib/hubmembers";
  import { resolveAppName } from "$lib/config";
  import { SUPPORT_EMAIL, moderationEntries, unblock } from "$lib/moderation";
  import { t, type MessageKey } from "$lib/i18n";

  $: me = $currentUser ? String($currentUser.id) : null;
  $: blocked = blockedPeople($moderationEntries);
  $: canAnswer = !!$standing && may($standing, "moderation");
  $: answerNote = $standing ? whyNot($standing, "moderation") : null;

  let reports: ReportRecord[] = [];
  let showSettled = false;
  let busy = "";
  let loadedFor = "";

  async function load(holon: string | null, settled: boolean): Promise<void> {
    const key = `${holon}:${settled}`;
    loadedFor = key;
    if (!holon) {
      reports = [];
      return;
    }
    try {
      const hs = await getHolosphere();
      const list = await listReports(hs, holon, { includeSettled: settled });
      if (loadedFor === key) reports = list;
    } catch {
      if (loadedFor === key) reports = [];
    }
  }
  $: void load($holonId, showSettled);
  const timer = setInterval(() => void load($holonId, showSettled), 30_000);
  onDestroy(() => clearInterval(timer));

  async function answer(r: ReportRecord, action: ReportAction): Promise<void> {
    if (!$holonId || busy) return;
    busy = r.id;
    try {
      const hs = await getHolosphere();
      await resolveReport(hs, $holonId, r, action, {
        by: me ?? undefined,
        signer: sessionSigner() ?? undefined,
        appName: resolveAppName(),
      });
      await load($holonId, showSettled);
    } catch (e) {
      showNotice((e as Error)?.message ?? String(e));
    } finally {
      busy = "";
    }
  }

  async function doUnblock(person: string): Promise<void> {
    if (!me) return;
    busy = person;
    try {
      await unblock(me, person);
    } finally {
      busy = "";
    }
  }

  const who = (id?: string, name?: string) =>
    name?.trim() || (id ? nameFor(id) : "") || $t("mod.someone");
  const reasonKey = (r: string) => `mod.reason.${r}` as MessageKey;
  const statusKey = (s: string) => `mod.status.${s}` as MessageKey;
  const when = (ms: number) =>
    new Date(ms).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
</script>

<h4 class="group">{$t("mod.groupSafety")}</h4>

{#if me}
  <div class="field" data-testid="blocked-list">
    {$t("mod.blockedList")}
    <span class="sub">{$t("mod.blockedListSub")}</span>
    {#if blocked.length === 0}
      <p class="empty">{$t("mod.blockedNone")}</p>
    {:else}
      <ul class="list">
        {#each blocked as b (b.id)}
          <li>
            <span class="who">{who(b.person, b.name)}</span>
            <button
              type="button"
              class="pill"
              disabled={busy === b.person}
              on:click={() => doUnblock(b.person)}>{$t("mod.unblock")}</button
            >
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

{#if $holonId && (canAnswer || reports.length > 0)}
  <div class="field" data-testid="reports">
    {$t("mod.reports")}
    <span class="sub">{$t("mod.reportsSub")}</span>
    {#if !canAnswer && answerNote}<p class="empty">{answerNote}</p>{/if}
    {#if reports.length === 0}
      <p class="empty">{$t("mod.reportsNone")}</p>
    {:else}
      <ul class="reports">
        {#each reports as r (r.id)}
          <li class="report">
            <div class="rhead">
              <Icon name="flag" />
              <strong>{$t(reasonKey(r.reason))}</strong>
              {#if r.status !== "open"}<span class="state"
                  >{$t(statusKey(r.status))}</span
                >{/if}
            </div>
            {#if r.title}<p class="rtitle">“{r.title}”</p>{/if}
            {#if r.note}<p class="rnote">{r.note}</p>{/if}
            <p class="meta">
              {[
                r.author
                  ? $t("mod.reportAbout", { name: who(r.author, r.authorName) })
                  : "",
                $t("mod.reportBy", { name: who(r.reporter, r.reporterName) }),
                when(r.at),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {#if r.status === "open"}
              <div class="ractions">
                <button
                  type="button"
                  class="pill"
                  disabled={!canAnswer || !!busy}
                  on:click={() => answer(r, "dismiss")}
                  >{$t("mod.dismiss")}</button
                >
                <button
                  type="button"
                  class="pill danger"
                  disabled={!canAnswer || !!busy}
                  on:click={() => answer(r, "remove")}
                  >{$t("mod.remove")}</button
                >
                {#if r.authorKey || r.author}
                  <button
                    type="button"
                    class="pill danger"
                    disabled={!canAnswer || !!busy}
                    on:click={() => answer(r, "block")}
                    >{$t("mod.removeBlock")}</button
                  >
                {/if}
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
    <label class="settled">
      <input type="checkbox" bind:checked={showSettled} />
      <span>{$t("mod.reportsShowSettled")}</span>
    </label>
  </div>
{/if}

<div class="field" data-testid="contact">
  <a class="contact" href={`mailto:${SUPPORT_EMAIL}`}>
    <Icon name="mail" />
    <span>{$t("mod.contact")}</span>
  </a>
  <span class="sub">{$t("mod.contactSub", { email: SUPPORT_EMAIL })}</span>
</div>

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
  .empty {
    margin: 0.2rem 0 0;
    font-weight: 400;
    font-size: 0.88rem;
    text-transform: none;
    color: var(--ink-soft);
  }
  .list,
  .reports {
    list-style: none;
    margin: 0.2rem 0 0;
    padding: 0;
  }
  .list li {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-height: 48px;
    border-top: 1px solid var(--line);
  }
  .who {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }
  .pill {
    min-height: 44px;
    padding: 0 1rem;
    border-radius: 999px;
    border: 1.5px solid var(--line);
    background: var(--card);
    color: var(--teal-ink);
    font: inherit;
    font-weight: 700;
    font-size: 0.88rem;
  }
  .pill.danger {
    color: var(--danger);
  }
  .pill:disabled {
    opacity: 0.5;
  }
  .list li,
  .report {
    font-size: 0.95rem;
    color: var(--ink);
  }
  .report {
    padding: 0.6rem 0;
    border-top: 1px solid var(--line);
    font-weight: 400;
  }
  .rhead {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    color: var(--ink);
  }
  .state {
    margin-left: auto;
    font-size: 0.8rem;
    color: var(--ink-soft);
  }
  .rtitle {
    margin: 0.3rem 0 0;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .rnote {
    margin: 0.2rem 0 0;
    font-size: 0.9rem;
    overflow-wrap: anywhere;
  }
  .meta {
    margin: 0.25rem 0 0;
    font-size: 0.8rem;
    color: var(--ink-soft);
  }
  .ractions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    margin-top: 0.5rem;
  }
  .settled {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 44px;
    font-weight: 400;
    font-size: 0.88rem;
  }
  .settled input {
    width: 1.2rem;
    height: 1.2rem;
    accent-color: var(--teal);
  }
  .contact {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 44px;
    color: var(--teal-ink);
    text-decoration: none;
    font-weight: 700;
  }
</style>
