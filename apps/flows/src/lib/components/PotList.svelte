<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // The Pots this device has opened, to get back to one in a tap: home
  // first, then the ones kept, then the rest by when they were last opened.
  // A row opens that Pot's map. What a person may do about a row — keep it,
  // make it home, remove it — waits behind its own "more" button, so the
  // list stays a list. All of it is this device's alone (`visitedPots.ts`):
  // nothing here is written to a relay.
  import { goto } from "$app/navigation";
  import { createEventDispatcher } from "svelte";
  import Icon from "./Icon.svelte";
  import {
    forgetPot,
    keepPot,
    makeHome,
    nameFor,
    openPot,
    pots,
  } from "$lib/graph";
  import { t } from "$lib/i18n";
  import { learnPotNames } from "$lib/names";
  import { showNotice } from "$lib/notice";
  import { orderVisited, type PotRow } from "$lib/visitedPots";

  const dispatch = createEventDispatcher<{ opened: string }>();

  $: rows = orderVisited($pots.visited, $pots.home);
  // A Pot listed before its name was read is asked about, quietly.
  $: unnamed = rows.filter((r) => !r.name).map((r) => r.id);
  $: if (unnamed.length) void learnPotNames(unnamed);

  /** The row whose "more" is open. */
  let more = "";
  const label = (r: PotRow) => nameFor(r.id, r.name);

  async function open(id: string) {
    void openPot(id);
    await goto("/");
    dispatch("opened", id);
  }
  function home(r: PotRow) {
    makeHome(r.id);
    more = "";
    showNotice($t("pots.madeHome", { name: label(r) }));
  }
  function remove(r: PotRow) {
    more = "";
    void forgetPot(r.id);
    showNotice($t("pots.removed", { name: label(r) }));
  }
</script>

<ul class="list">
  {#each rows as r (r.id)}
    {@const here = r.id === $pots.shown}
    <li>
      <div class="line">
        <button
          class="row"
          aria-current={here ? "true" : undefined}
          on:click={() => open(r.id)}
        >
          <span class="who">
            <span class="name">{label(r)}</span>
            {#if r.home || r.kept || here}
              <span class="meta">
                {#if r.home}
                  <span class="tag home"
                    ><Icon name="home" />{$t("pots.home")}</span
                  >
                {/if}
                {#if r.kept}<span class="tag">{$t("pots.kept")}</span>{/if}
                {#if here}<span>{$t("pots.here")}</span>{/if}
              </span>
            {/if}
          </span>
        </button>
        {#if !r.home}
          <button
            class="dots"
            class:on={more === r.id}
            aria-expanded={more === r.id}
            aria-label={$t("pots.more", { name: label(r) })}
            on:click={() => (more = more === r.id ? "" : r.id)}
            ><Icon name="more" /></button
          >
        {/if}
      </div>
      {#if more === r.id && !r.home}
        <div class="acts">
          <button on:click={() => keepPot(r.id, !r.kept)}
            >{r.kept ? $t("pots.unkeep") : $t("pots.keep")}</button
          >
          <button on:click={() => home(r)}>{$t("pots.makeHome")}</button>
          <button class="away" on:click={() => remove(r)}
            >{$t("pots.remove")}</button
          >
        </div>
      {/if}
    </li>
  {/each}
</ul>
<p class="note">{$t("pots.note")}</p>

<style>
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    overflow: hidden;
  }
  li + li {
    border-top: 1px solid var(--line);
  }
  .line {
    display: flex;
    align-items: stretch;
  }
  .row {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    min-height: 56px;
    padding: 8px 8px 8px 16px;
    text-align: left;
    color: var(--ink);
  }
  .row[aria-current] {
    background: var(--teal-wash);
  }
  .who {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .name {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 8px;
    font-size: 0.8rem;
    color: var(--muted);
  }
  .tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 8px;
    border-radius: 999px;
    border: 1px solid var(--line);
    font-weight: 700;
    font-size: 0.74rem;
    color: var(--ink-soft);
  }
  .tag.home {
    border-color: transparent;
    background: var(--teal);
    color: var(--on-teal);
  }
  .dots {
    flex: 0 0 auto;
    width: 48px;
    min-height: 48px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 1.25rem;
    color: var(--muted);
  }
  .dots.on {
    color: var(--teal-ink);
  }
  .row[aria-current] + .dots {
    background: var(--teal-wash);
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: 0 4px;
    padding: 0 8px 6px;
    border-top: 1px dashed var(--line);
  }
  .acts button {
    min-height: 44px;
    padding: 0 10px;
    font-size: 0.88rem;
    font-weight: 700;
    color: var(--teal-ink);
  }
  .acts .away {
    color: var(--ink-soft);
  }
  .note {
    margin: 10px 4px 0;
    font-size: 0.82rem;
    line-height: 1.4;
    color: var(--muted);
  }
</style>
