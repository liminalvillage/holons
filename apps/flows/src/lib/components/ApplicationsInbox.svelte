<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // A pot's waiting requests, for whoever runs it. Approving adds the one
  // asking with an equal share — each card says what share that is before
  // the tap, and the split above is where it is changed after; declining
  // says why. Nothing here is shown to anyone else, and nothing shows at
  // all while nobody is waiting and the door is open.
  // It is watched: an ask sent while the page is open shows up at once.
  import {
    SPLIT_LOOP,
    addRecipient,
    previewDraft,
    seatableParty,
    watchApplications,
    type Application,
    type SplitDraft,
  } from "@holons/core/flows";
  import { createEventDispatcher, onDestroy, onMount } from "svelte";
  import {
    approve,
    decline,
    fundApplications,
    setOpen,
  } from "$lib/applications";
  import { isPlaceholderName } from "@holons/core/identity";
  import { index, labelOf } from "$lib/graph";
  import { learnNames, personNames } from "$lib/names";
  import { getHolosphere } from "$lib/holosphere";
  import { locale, t, pctOf } from "$lib/i18n";
  import { loadSplit } from "$lib/split";
  import { showNotice } from "$lib/notice";

  export let fund: string;

  const dispatch = createEventDispatcher<{ changed: void }>();

  /** The pot takes requests: read here, and bound by the page for its invite link. */
  export let open = true;

  let pending: Application[] = [];
  let loaded = false;
  let busy = "";
  let declining = "";
  let reason = "";
  /** Approved, but on a ring the split passes nothing to: said until the split changes. */
  let unpaid = "";

  /** The split as stored: what an approval would be added to. */
  let split: SplitDraft | null = null;
  async function read() {
    const ctx = await fundApplications(fund);
    pending = ctx.pending;
    open = ctx.open;
    loaded = true;
    split = ctx.pending.length ? await loadSplit(fund) : null;
  }
  /** The share approving would give, and how many others make room for it. */
  $: effect = (a: Application) => {
    if (!split || split.recipients.some((r) => r.id === a.party)) return null;
    const kind = seatableParty(a.party)?.kind ?? "person";
    const row = previewDraft(
      addRecipient(split, { id: a.party, kind }),
    ).rows.find((r) => r.id === a.party);
    return row
      ? { pct: $pctOf(row.percentage), others: split.recipients.length }
      : null;
  };
  // New asks, withdrawals and answers show as the relays deliver them.
  let stop: (() => void) | null = null;
  let gone = false;
  onMount(() => {
    void read();
    void getHolosphere().then((hs) => {
      if (!gone) stop = watchApplications(hs, fund, () => void read());
    });
  });
  onDestroy(() => {
    gone = true;
    stop?.();
  });

  // The map's name for them, else the name they asked under, else what they
  // call themselves, else their id made short.
  $: nameOf = (a: Application) => {
    const known = $index?.byId.get(a.party)?.label;
    if (known && !isPlaceholderName(known, a.party)) return known;
    if (a.name && !isPlaceholderName(a.name, a.party)) return a.name;
    return $personNames[a.party.toLowerCase()] || labelOf(a.party);
  };
  $: void learnNames(pending.map((a) => a.party));

  async function run(id: string, work: () => Promise<unknown>, done: string) {
    busy = id;
    try {
      await work();
      showNotice(done);
      declining = "";
      reason = "";
      await read();
      dispatch("changed");
    } catch (err) {
      const loop = err as { code?: string; holon?: string };
      showNotice(
        loop?.code === SPLIT_LOOP
          ? $t("split.loop", { name: labelOf(loop.holon ?? "") })
          : $t("apply.failed"),
      );
    } finally {
      busy = "";
    }
  }
</script>

{#if unpaid}
  <div class="notice warn unpaid" role="status">
    <p>{$t("inbox.unpaid", { name: unpaid })}</p>
    <a class="btn quiet small" href="/h/{encodeURIComponent(fund)}/split"
      >{$t("inbox.changeSplit")}</a
    >
  </div>
{/if}

{#if loaded}
  <h2 class="section-title" class:sr-only={!pending.length && open}>
    {pending.length
      ? `${$t("inbox.title")} · ${pending.length}`
      : $t("inbox.title")}
  </h2>
  <div class="card inbox" class:alone={!pending.length && open}>
    {#if !pending.length && !open}
      <p class="muted">{$t("inbox.closed")}</p>
    {/if}
    {#each pending as a (a.id)}
      <article>
        <header>
          <b>{nameOf(a)}</b>
          <i
            >{new Date(a.createdAt * 1000).toLocaleDateString($locale)}
            {#if !a.verified}· {$t("inbox.unverified")}{/if}</i
          >
        </header>
        {#if a.note}<p class="note">{a.note}</p>{/if}
        {#if effect(a)}
          <p class="effect">
            {effect(a)?.others
              ? $t("inbox.effect", { pct: effect(a)?.pct ?? "" })
              : $t("inbox.effectFirst", { pct: effect(a)?.pct ?? "" })}
          </p>
        {/if}
        {#if declining === a.id}
          <form
            on:submit|preventDefault={() =>
              run(
                a.id,
                () => decline(fund, a.id, reason.trim() || undefined),
                $t("inbox.declined"),
              )}
          >
            <label class="sr-only" for="why-{a.id}">{$t("inbox.reason")}</label>
            <input
              id="why-{a.id}"
              bind:value={reason}
              placeholder={$t("inbox.reason")}
              maxlength="200"
            />
            <div class="acts">
              <button class="btn danger small" type="submit" disabled={!!busy}
                >{$t("claim.decline")}</button
              >
              <button
                class="btn quiet small"
                type="button"
                on:click={() => (declining = "")}>{$t("nav.back")}</button
              >
            </div>
          </form>
        {:else}
          <div class="acts">
            <button
              class="btn small"
              disabled={!!busy}
              on:click={() =>
                run(
                  a.id,
                  async () => {
                    const name = nameOf(a);
                    const out = await approve(fund, a.id);
                    unpaid = out.pays ? "" : name;
                  },
                  $t("inbox.approved", { name: nameOf(a) }),
                )}>{$t("inbox.approve")}</button
            >
            <button
              class="btn quiet small"
              disabled={!!busy}
              on:click={() => {
                declining = a.id;
                reason = "";
              }}>{$t("claim.decline")}</button
            >
          </div>
        {/if}
      </article>
    {/each}
    <label class="toggle">
      <input
        type="checkbox"
        checked={open}
        disabled={!!busy}
        on:change={(e) => {
          const next = e.currentTarget.checked;
          void run(
            "open",
            () => setOpen(fund, next),
            next ? $t("inbox.opened") : $t("inbox.closedNow"),
          );
        }}
      />
      <span>{$t("inbox.takeApplications")}</span>
    </label>
  </div>
{/if}

<style>
  .effect {
    font-size: 0.86rem;
    font-weight: 600;
    color: var(--ink-soft);
  }
  .inbox {
    display: grid;
    gap: 14px;
  }
  /* Nothing waiting: only the switch, with room above it. */
  .inbox.alone {
    margin-top: 20px;
    padding: 6px 16px;
    box-shadow: none;
  }
  article {
    display: grid;
    gap: 6px;
    padding-bottom: 14px;
    border-bottom: 1px solid var(--line);
  }
  header {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  header b {
    font-weight: 700;
    overflow-wrap: anywhere;
  }
  header i {
    font-style: normal;
    font-size: 0.78rem;
    color: var(--muted);
  }
  .note {
    font-size: 0.94rem;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .acts {
    display: flex;
    gap: 8px;
    margin-top: 4px;
  }
  .small {
    min-height: 40px;
    padding: 0 14px;
    font-size: 0.86rem;
  }
  input:not([type]) {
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
  .toggle {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    font-weight: 600;
    font-size: 0.92rem;
  }
  .toggle input {
    width: 22px;
    height: 22px;
    accent-color: var(--teal);
  }
  .unpaid {
    display: grid;
    gap: 8px;
    justify-items: start;
    margin-top: 12px;
  }
  .unpaid .small {
    min-height: 40px;
    padding: 0 14px;
    font-size: 0.86rem;
  }
</style>
