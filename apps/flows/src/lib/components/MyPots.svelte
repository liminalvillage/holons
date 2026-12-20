<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // The pots a person runs, as the first thing their own page shows: each
  // one a row to open, with a count of who is waiting to join it, and one
  // button to start another. Which pots those are is each pot's own word
  // (`canSteer`), asked of the ones this key started (the registry
  // remembers, on any device), the ones this device saw them run, and the
  // ones that seat them.
  import { proposalsAwaiting, type FlowGraphIndex } from "@holons/core/flows";
  import { goto } from "$app/navigation";
  import Icon from "./Icon.svelte";
  import KindChip from "./KindChip.svelte";
  import StartSheet from "./StartSheet.svelte";
  import { canSteer } from "$lib/account";
  import { fundApplications } from "$lib/applications";
  import { adopt } from "$lib/graph";
  import { t, pctOf } from "$lib/i18n";
  import { steeredHolons } from "$lib/me";
  import { sessionKeyPub } from "$lib/sessionKey";
  import { readProposals } from "$lib/split";
  import { recallStarted } from "$lib/start";
  import { hrefFor } from "$lib/urls";

  export let index: FlowGraphIndex | null;
  export let selfId: string;
  /** Above a person's own account: with no pot to list, one quiet link is enough. */
  export let quiet = false;

  let ids: string[] = [];
  let waiting: Record<string, number> = {};
  /** Proposals to change a pot's split that still wait on my yes or no. */
  let voting: Record<string, number> = {};
  let reading = true;
  let starting = false;
  /** Requests are counted for this many pots: each count is a read. */
  const COUNTED = 40;

  let readFor = "";
  async function read(key: string) {
    await recallStarted();
    if (key !== readFor) return;
    const found = await steeredHolons(index, selfId, canSteer, adopt);
    if (key !== readFor) return;
    ids = found;
    reading = false;
    const counts = await Promise.all(
      found
        .slice(0, COUNTED)
        .map(async (id) => (await fundApplications(id)).pending.length),
    );
    if (key !== readFor) return;
    waiting = Object.fromEntries(
      found.slice(0, COUNTED).map((id, i) => [id, counts[i]]),
    );
    // Only a pot with other admins can hold a change waiting on my word.
    const me = $sessionKeyPub ?? "";
    const votes = await Promise.all(
      found.slice(0, COUNTED).map(async (id) => {
        const ctx = me ? await readProposals(id) : null;
        return ctx && ctx.admins > 1
          ? proposalsAwaiting(ctx.open, me, ctx.stale).length
          : 0;
      }),
    );
    if (key !== readFor) return;
    voting = Object.fromEntries(
      found.slice(0, COUNTED).map((id, i) => [id, votes[i]]),
    );
  }
  // Asked again when the key arrives (a PIN typed after a reload) and when
  // the map first lands; a map that merely redraws is not a reason.
  $: {
    const key = `${selfId}:${$sessionKeyPub ?? ""}:${index ? "map" : ""}`;
    if (key !== readFor) {
      readFor = key;
      void read(key);
    }
  }

  // Listed as the tree they make: a pot, then the pots of mine it passes
  // money to, indented under it — so twelve pots read as three funds and
  // their projects, not as twelve names.
  $: rows = (() => {
    const map = index;
    if (!map) return [];
    const mine = new Set(ids.filter((id) => map.byId.has(id)));
    const under = (id: string) =>
      [...(map.out.get(id) ?? [])]
        .filter((l) => l.local > 0 && mine.has(l.target))
        .sort((a, z) => z.local - a.local)
        .map((l) => l.target);
    const hasParent = (id: string) =>
      (map.into.get(id) ?? []).some((l) => mine.has(l.source));
    const tops = [...mine]
      .filter((id) => !hasParent(id))
      .map((id) => map.byId.get(id)!)
      .sort((a, z) => z.share - a.share || a.label.localeCompare(z.label));
    const out: {
      node: (typeof tops)[number];
      depth: number;
      /** The rows it is listed under, outermost first. */
      path: string[];
      /** How many rows are listed under it. */
      inside: number;
    }[] = [];
    const seen = new Set<string>();
    const walk = (id: string, path: string[]) => {
      if (seen.has(id)) return;
      seen.add(id);
      const row = {
        node: map.byId.get(id)!,
        depth: path.length,
        path,
        inside: 0,
      };
      out.push(row);
      const at = out.length;
      for (const child of under(id)) walk(child, [...path, id]);
      row.inside = out.length - at;
    };
    for (const top of tops) walk(top.id, []);
    // A ring of pots that pay each other has no top: list what is left.
    for (const id of mine) walk(id, []);
    return out;
  })();
  /** A long list folds: a pot's own pots can be put away under it. */
  const FOLDS_FROM = 10;
  let shut = new Set<string>();
  $: folds = rows.length > FOLDS_FROM;
  $: shown = folds
    ? rows.filter((r) => !r.path.some((id) => shut.has(id)))
    : rows;
  function fold(id: string) {
    const next = new Set(shut);
    if (!next.delete(id)) next.add(id);
    shut = next;
  }
  /** What waits on a pot, and — while it is folded — on the pots under it. */
  $: countAt = (counts: Record<string, number>, id: string) =>
    (counts[id] ?? 0) +
    (folds && shut.has(id)
      ? rows
          .filter((r) => r.path.includes(id))
          .reduce((sum, r) => sum + (counts[r.node.id] ?? 0), 0)
      : 0);
  $: waitingAt = (id: string) => countAt(waiting, id);
  $: votingAt = (id: string) => countAt(voting, id);
</script>

{#if !rows.length && !$sessionKeyPub}
  <!-- No key held: which pots are theirs cannot be asked. The page says so above. -->
{:else if quiet && !rows.length}
  {#if !reading}
    <button class="new lone" on:click={() => (starting = true)}
      ><Icon name="plus" />{$t("start.title")}</button
    >
  {/if}
{:else}
  <div class="top">
    <h2 class="section-title">
      {rows.length ? `${$t("mine.title")} · ${rows.length}` : $t("mine.title")}
    </h2>
    {#if rows.length}
      <button class="new" on:click={() => (starting = true)}
        ><Icon name="plus" />{$t("mine.new")}</button
      >
    {/if}
  </div>
  {#if rows.length}
    <ul class="list">
      {#each shown as { node: n, depth, inside } (n.id)}
        <li style="padding-left:{Math.min(depth, 3) * 18}px">
          {#if folds && inside}
            <button
              class="fold"
              class:shut={shut.has(n.id)}
              aria-expanded={!shut.has(n.id)}
              aria-label={$t("mine.fold", { name: n.label })}
              on:click={() => fold(n.id)}><Icon name="chevron-down" /></button
            >
          {/if}
          <a
            class="row"
            class:folding={folds && inside}
            class:leaf={folds && !inside}
            href={hrefFor(n)}
          >
            <span class="who">
              <span class="name">{n.label}</span>
              <span class="meta">
                <KindChip kind={n.kind} />
                {#if n.kind !== "pot"}
                  <span class="note"
                    >{n.share > 0
                      ? $t("party.ofPot", { pct: $pctOf(n.share) })
                      : $t("mine.notAdded")}</span
                  >
                {/if}
                {#if folds && shut.has(n.id)}
                  <span class="note">{$t("mine.inside", { n: inside })}</span>
                {/if}
              </span>
            </span>
            {#if waitingAt(n.id) || votingAt(n.id)}
              <span class="badges">
                {#if votingAt(n.id)}
                  <span class="badge"
                    >{$t("mine.toVote", { n: votingAt(n.id) })}</span
                  >
                {/if}
                {#if waitingAt(n.id)}
                  <span class="badge"
                    >{$t("mine.waiting", { n: waitingAt(n.id) })}</span
                  >
                {/if}
              </span>
            {/if}
            <span class="go"><Icon name="chevron-right" /></span>
          </a>
        </li>
      {/each}
    </ul>
  {:else if reading}
    <p class="muted">{$t("fund.reading")}</p>
  {:else}
    <div class="card none">
      <p>{$t("mine.none")}</p>
      <button class="btn" on:click={() => (starting = true)}
        ><Icon name="plus" />{$t("start.title")}</button
      >
    </div>
  {/if}
{/if}

{#if starting}
  <StartSheet
    on:close={() => (starting = false)}
    on:started={(e) => {
      starting = false;
      void goto(`/h/${encodeURIComponent(e.detail)}`);
    }}
  />
{/if}

<style>
  .top {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px;
  }
  .new {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 4px;
    font-weight: 700;
    font-size: 0.9rem;
    color: var(--teal-ink);
  }
  .new.lone {
    margin-top: 8px;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    overflow: hidden;
  }
  li {
    display: flex;
    align-items: stretch;
  }
  li + li {
    border-top: 1px solid var(--line);
  }
  .row {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 64px;
    padding: 10px 10px 10px 16px;
    text-decoration: none;
    color: var(--ink);
  }
  .row.folding {
    padding-left: 2px;
  }
  /* Beside rows that fold, one that does not starts where their names do. */
  .row.leaf {
    padding-left: 46px;
  }
  .fold {
    flex: 0 0 auto;
    width: 44px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 1.05rem;
    color: var(--muted);
    transition: transform 0.15s;
  }
  .fold.shut {
    transform: rotate(-90deg);
  }
  .who {
    flex: 1 1 auto;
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
  .badges {
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
  }
  .badge {
    flex: 0 0 auto;
    padding: 3px 10px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--caution) 20%, var(--card));
    color: var(--ink);
    font-size: 0.76rem;
    font-weight: 700;
    white-space: nowrap;
  }
  .go {
    flex: 0 0 auto;
    color: var(--muted);
  }
  .none {
    display: grid;
    gap: 10px;
    justify-items: start;
  }
  .none p {
    color: var(--ink-soft);
  }
</style>
