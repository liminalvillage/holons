<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // The front door. Signed in, it is MINE: the pots I run (and who waits
  // to join them), then where I am paid and what I can collect, and my own
  // diagram — who my income comes through, what I pass on. Signed out, it is the way in: sign in, or go straight to a party by
  // pasting a wallet address, an id or a name, or look at the whole map —
  // none of which needs an account.
  import { goto } from "$app/navigation";
  import FlowList from "$lib/components/FlowList.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import LoginCard from "$lib/components/LoginCard.svelte";
  import AccountScreen from "$lib/components/AccountScreen.svelte";
  import SnapshotBadge from "$lib/components/SnapshotBadge.svelte";
  import SnapshotStatus from "$lib/components/SnapshotStatus.svelte";
  import WalletCard from "$lib/components/WalletCard.svelte";
  import MeCard from "$lib/components/MeCard.svelte";
  import MyPots from "$lib/components/MyPots.svelte";
  import PotList from "$lib/components/PotList.svelte";
  import MyRequests from "$lib/components/MyRequests.svelte";
  import { currentUser } from "$lib/auth";
  import { index, pots, snapshot } from "$lib/graph";
  import { t, pctOf } from "$lib/i18n";
  import { potLive } from "$lib/live";
  import { loadPayout, myParties, quietWalletAddress } from "$lib/me";
  import { addressHref, hrefFor, parseTarget, searchHref } from "$lib/urls";
  import type { FlowListRow } from "$lib/viewTypes";

  $: selfId = $currentUser ? String($currentUser.id) : null;

  // The addresses that are mine: the wallet this browser already shares, and
  // where I said to be paid.
  let wallet: string | null = null;
  let payout: string | null = null;
  let askedFor = "";
  $: if (selfId && selfId !== askedFor) {
    askedFor = selfId;
    void quietWalletAddress().then((a) => (wallet = a));
    void loadPayout(selfId, $potLive.record?.chainId ?? null).then(
      (a) => (payout = a),
    );
  }

  $: mine = myParties($index, selfId, [wallet, payout]);
  $: me = mine.find((m) => m.via === "self") ?? null;
  $: meNode = me && $index ? ($index.byId.get(me.id) ?? null) : null;
  $: others = mine
    .filter((m) => m.via === "address")
    .map((m) => $index?.byId.get(m.id))
    .filter((n): n is NonNullable<typeof n> => !!n)
    .map(
      (n): FlowListRow => ({
        id: n.id,
        label: n.label,
        kind: n.kind,
        value: $pctOf(n.share),
      }),
    );
  $: settled = $snapshot.status !== "loading";
  /** More than one Pot opened on this device: the way back to each. */
  $: severalPots =
    new Set([$pots.home, ...$pots.visited.map((p) => p.id)].filter(Boolean))
      .size > 1;

  let pasted = "";
  function go() {
    const target = parseTarget(pasted);
    if (!target) return;
    if (target.type === "address") void goto(addressHref(target.value));
    else void goto(searchHref(target.value));
  }
</script>

<svelte:head><title>Flows</title></svelte:head>

{#if $currentUser && selfId}
  <SnapshotStatus first={false} />

  <MeCard />
  <MyPots index={$index} {selfId} quiet={!!meNode} />
  {#if severalPots}
    <h2 class="section-title">{$t("pots.title")}</h2>
    <PotList />
  {/if}

  {#if meNode && $index}
    <AccountScreen index={$index} id={meNode.id} own headless />
  {:else if settled || $index}
    <!-- Seated nowhere yet: what became of what they asked is still theirs to read. -->
    <MyRequests index={$index} party={selfId} />
    <h2 class="section-title">{$t("wallet.title")}</h2>
    <WalletCard party={selfId} rest={0} editable />
    <a class="more" href={searchHref("", "pots")}
      ><Icon name="search" />{$t("account.findMore")}</a
    >
  {/if}

  {#if others.length}
    <h2 class="section-title">{$t("me.paidAtWallet")}</h2>
    <p class="muted lead">{$t("me.paidAtWalletBody")}</p>
    <FlowList
      rows={others}
      hrefOf={(r) => {
        const n = $index?.byId.get(r.id);
        return n ? hrefFor(n) : null;
      }}
    />
  {/if}

  {#if $index}<p class="foot"><SnapshotBadge /></p>{/if}
{:else}
  <header class="hero">
    <h1>{$t("landing.title")}</h1>
    <p class="muted">{$t("landing.lead")}</p>
  </header>

  <div class="card login"><LoginCard /></div>

  <a class="btn wide" href="/eco"
    ><Icon name="globe" />{$t("landing.explore")}</a
  >
  <div class="links">
    <a class="btn quiet" href="/story"
      ><Icon name="sprout" />{$t("landing.story")}</a
    >
    <a class="btn quiet" href="/rise"
      ><Icon name="rise" />{$t("landing.rise")}</a
    >
  </div>

  <h2 class="section-title">{$t("landing.findTitle")}</h2>
  <form class="find" on:submit|preventDefault={go}>
    <label class="sr-only" for="find">{$t("landing.findField")}</label>
    <input
      id="find"
      bind:value={pasted}
      placeholder={$t("landing.findPlaceholder")}
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      enterkeyhint="go"
    />
    <button class="btn" type="submit" disabled={!pasted.trim()}
      >{$t("landing.go")}</button
    >
  </form>
{/if}

<style>
  .hero h1 {
    font-size: 1.6rem;
    line-height: 1.2;
  }
  .hero {
    display: grid;
    gap: 8px;
    margin-bottom: 18px;
  }
  .more {
    display: flex;
    width: fit-content;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    margin-top: 6px;
    font-weight: 700;
    font-size: 0.9rem;
    color: var(--teal-ink);
    text-decoration: none;
  }
  .lead {
    font-size: 0.9rem;
    margin-bottom: 10px;
  }
  .wide {
    width: 100%;
  }
  .links {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin-top: 8px;
  }
  .find {
    display: flex;
    gap: 8px;
  }
  .find input {
    flex: 1 1 auto;
    min-width: 0;
    min-height: var(--tap);
    padding: 0 14px;
    border-radius: 14px;
    border: 1.5px solid var(--line);
    background: var(--card);
    color: var(--ink);
    font: inherit;
    font-size: 16px;
  }
  .login {
    padding: 18px 14px;
    margin-bottom: 18px;
  }
  .foot {
    margin-top: 22px;
  }
</style>
