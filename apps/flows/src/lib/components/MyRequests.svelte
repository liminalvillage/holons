<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // The pots a person asked to join from this device, and where each ask
  // stands — waiting, approved, or declined with the reason the admin gave.
  // For someone no map seats yet (a newcomer who only asked), this is the
  // one place their own page says what became of it.
  import type { FlowGraphIndex } from "@holons/core/flows";
  import { myApplications, type MyApplication } from "$lib/applications";
  import { nameFor } from "$lib/graph";
  import { locale, t, type MessageKey } from "$lib/i18n";
  import { learnPotNames, potNames } from "$lib/names";
  import { hrefFor } from "$lib/urls";

  export let index: FlowGraphIndex | null;
  /** Who asked: the signed-in person. */
  export let party: string;

  const STATUS: Record<MyApplication["application"]["status"], MessageKey> = {
    pending: "apply.status.pending",
    approved: "apply.status.approved",
    declined: "apply.status.declined",
    withdrawn: "apply.status.withdrawn",
  };

  let applications: MyApplication[] = [];
  let readFor = "";
  $: if (party && party !== readFor) {
    readFor = party;
    const asked = party;
    void myApplications(asked).then((list) => {
      if (asked === party) applications = list;
    });
  }
  // A pot this device's map does not reach is still called by its name.
  $: void learnPotNames(
    applications.map((a) => a.fund).filter((id) => !index?.byId.has(id)),
  );
  $: nameOf = (id: string) =>
    index?.byId.get(id)?.label ?? $potNames[id] ?? nameFor(id);
</script>

{#if applications.length}
  <h2 class="section-title">{$t("account.applications")}</h2>
  <ul class="apps">
    {#each applications as a (a.fund)}
      {@const fund = index?.byId.get(a.fund)}
      <li>
        <a
          class="app"
          href={fund ? hrefFor(fund) : `/h/${encodeURIComponent(a.fund)}`}
        >
          <span class="who">
            <b>{nameOf(a.fund)}</b>
            <i
              >{new Date(a.application.createdAt * 1000).toLocaleDateString(
                $locale,
              )}{#if a.application.reason}{" · "}{a.application.reason}{/if}</i
            >
          </span>
          <span class="status {a.application.status}"
            >{$t(STATUS[a.application.status])}</span
          >
        </a>
      </li>
    {/each}
  </ul>
{/if}

<style>
  .apps {
    list-style: none;
    margin: 0;
    padding: 0;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    overflow: hidden;
  }
  .apps li + li {
    border-top: 1px solid var(--line);
  }
  .app {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 56px;
    padding: 8px 14px;
    text-decoration: none;
    color: inherit;
  }
  .who {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .who b {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .who i {
    font-style: normal;
    font-size: 0.78rem;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .status {
    font-size: 0.72rem;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--teal-wash);
    color: var(--teal-ink);
    white-space: nowrap;
  }
  .status.pending {
    background: color-mix(in srgb, var(--caution) 18%, var(--card));
    color: var(--ink);
  }
  .status.declined {
    background: color-mix(in srgb, var(--danger, #b3261e) 14%, var(--card));
    color: var(--ink);
  }
</style>
