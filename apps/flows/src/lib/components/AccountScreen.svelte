<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // One account, the way a bank shows one: whose it is, what is in it, what
  // can be done with it — then where the money comes from, where it goes,
  // and what happened. A person, a project, a fund and the Pot all open on
  // this same screen; what differs is only what their reader may do.
  //
  // For whoever runs a pot, the screen is where it is built, in the order
  // the work goes: where its money goes (the split, edited in place — add
  // pots and people, or start new pots right here), who is in it (requests,
  // the invite link, admins), then the money. Everyone else reads the same
  // account with these buttons:
  //
  //   Claim       take money out, when there is some to take
  //   Pay in      pay money in: the Pot's address, the collective's page
  //   Split       how the pot divides what reaches it
  //   Ask to join ask a pot to add you, or a pot you run
  //   Give        give the thing itself — space, tools, seeds, skills,
  //               time — at any level: the Pot, a fund, a project, a person
  //
  // The balance is read live (`loadStatement`); the lists and the diagram
  // below it come off the map.
  import type {
    Application,
    FlowGraphIndex,
    ResourceOffer,
    ResourcesContext,
  } from "@holons/core/flows";
  import { isClaimWindowOpen } from "@holons/core/flows";
  import ActionRow from "./ActionRow.svelte";
  import ActivityList from "./ActivityList.svelte";
  import ApplicationsInbox from "./ApplicationsInbox.svelte";
  import ApplySheet from "./ApplySheet.svelte";
  import ClaimProjectSheet from "./ClaimProjectSheet.svelte";
  import ProjectClaimsInbox from "./ProjectClaimsInbox.svelte";
  import BalanceCard from "./BalanceCard.svelte";
  import ClaimSheet from "./ClaimSheet.svelte";
  import FundSheet from "./FundSheet.svelte";
  import GiveSheet from "./GiveSheet.svelte";
  import OfferSheet from "./OfferSheet.svelte";
  import ResourcesSection from "./ResourcesSection.svelte";
  import TraceCard from "./TraceCard.svelte";
  import Icon from "./Icon.svelte";
  import KindChip from "./KindChip.svelte";
  import InviteCard from "./InviteCard.svelte";
  import NamePrompt from "./NamePrompt.svelte";
  import KeysSection from "./KeysSection.svelte";
  import PartyScreen from "./PartyScreen.svelte";
  import RenameSheet from "./RenameSheet.svelte";
  import SignInSheet from "./SignInSheet.svelte";
  import SplitEditor from "./SplitEditor.svelte";
  import WalletCard from "./WalletCard.svelte";
  import {
    EMPTY_STATEMENT,
    activityOf,
    canSteer,
    loadFund,
    loadStatement,
    type ActivityRow,
    type Statement,
  } from "$lib/account";
  import {
    fundApplications,
    myApplications,
    type MyApplication,
  } from "$lib/applications";
  import { seatingHolonOf } from "$lib/projectClaims";
  import { currentUser, displayName } from "$lib/auth";
  import { adopt, labelOf, nameFor, openPot, pots } from "$lib/graph";
  import { page } from "$app/stores";
  import { locale, t, type MessageKey, pctOf } from "$lib/i18n";
  import { potLive } from "$lib/live";
  import { loadPayout, rememberSteered, steeredHolons } from "$lib/me";
  import { EMPTY_RESOURCES, accountResources } from "$lib/resources";
  import { sessionKeyPub } from "$lib/sessionKey";
  import { goto } from "$app/navigation";
  import { readRememberedKey } from "$lib/rememberKey";
  import LoginCard from "./LoginCard.svelte";
  import { hrefFor, searchHref } from "$lib/urls";
  import type { AccountAction } from "$lib/viewTypes";

  export let index: FlowGraphIndex;
  export let id: string;
  /** The signed-in person IS this party. */
  export let own = false;
  /** Under a page that already greets the person: no name on top. */
  export let headless = false;

  $: node = index.byId.get(id)!;
  $: isHolon = node.kind !== "person" && node.kind !== "placeholder";
  $: selfId = $currentUser ? String($currentUser.id) : null;
  /** This person's key, still sealed on this device behind its PIN. */
  $: remembered =
    selfId && !$sessionKeyPub
      ? readRememberedKey()?.pubkey === selfId.toLowerCase()
      : false;

  let statement: Statement = EMPTY_STATEMENT;
  let reading = true;
  let payout: string | null = null;
  let steer = false;
  let queue: ActivityRow[] = [];
  let applications: MyApplication[] = [];
  /** The holons I steward, to ask on their behalf. */
  let mine: string[] = [];
  let sheet:
    | "none"
    | "claim"
    | "fund"
    | "apply"
    | "give"
    | "offer"
    | "claimProject"
    | "rename"
    | "signIn" = "none";
  let resources: ResourcesContext = EMPTY_RESOURCES;
  let readingResources = true;
  /** The offer a give answers, or an offer being edited. */
  let offer: ResourceOffer | null = null;

  async function readResources(force = false) {
    readingResources = true;
    resources = await accountResources(id, force);
    readingResources = false;
  }

  /** A balance that has not come in by then is shown as unknown, not "…". */
  const READ_MS = 12_000;
  async function read(force = false) {
    reading = true;
    const was = id;
    const late = new Promise<null>((r) => setTimeout(() => r(null), READ_MS));
    const got = await Promise.race([
      Promise.all([
        loadStatement(id, force),
        loadPayout(id, $potLive.record?.chainId ?? null),
      ]),
      late,
    ]);
    if (was !== id) return;
    const [next, address] = got ?? [
      { ...EMPTY_STATEMENT, partial: true },
      null,
    ];
    statement = next;
    payout = address ?? node.payout ?? null;
    reading = false;
  }

  async function readRole() {
    steer = isHolon ? await canSteer(id) : false;
    queue = steer
      ? activityOf(await loadFund(id, true)).filter(
          (r) =>
            r.claim.status === "pending" ||
            r.claim.status === "approved" ||
            r.claim.status === "disputed",
        )
      : [];
    applications = own || steer ? await myApplications(id) : [];
    if (selfId && steer) rememberSteered(selfId, id);
    mine = await steeredHolons(index, selfId, canSteer, adopt);
    rootSteer =
      steer && root && root.id !== id ? await canSteer(root.id) : false;
    await readAsked();
  }

  /** The asks waiting on this pot from me, or from a pot I run. */
  let asked = false;
  /** The last ask of mine here was declined: the page says so, with the reason. */
  let declined: Application | null = null;
  async function readAsked() {
    if (!isHolon || !selfId || steer) {
      asked = false;
      declined = null;
      return;
    }
    const standing = (await fundApplications(id)).byParty;
    const here = [selfId, ...mine]
      .map((p) => standing[p])
      .filter((a): a is Application => !!a);
    asked = here.some((a) => a.status === "pending");
    declined =
      asked || here.some((a) => a.status === "approved")
        ? null
        : (here
            .filter((a) => a.status === "declined")
            .sort(
              (a, z) =>
                (z.decidedAt ?? z.createdAt) - (a.decidedAt ?? a.createdAt),
            )[0] ?? null);
  }

  // Read when the account, the reader or the Pot's state changes.
  let readFor = "";
  $: {
    // The key too: after a reload the person is known before their key is
    // back, and what they may do here changes when it arrives.
    const key = `${id}:${selfId ?? ""}:${$sessionKeyPub ?? ""}:${$potLive.status}`;
    if (key !== readFor) {
      readFor = key;
      void read();
      void readRole();
      void readResources();
    }
  }
  const refresh = () => {
    void read(true);
    void readRole();
    void readResources(true);
  };

  /**
   * Signed in, but nothing this session writes would be signed as the
   * person: a key sign-in is held in memory only, and a reload drops it.
   * Offering to act would record entries nobody counts.
   */
  $: unsigned = !!selfId && !$sessionKeyPub;
  $: acting = own && !unsigned;

  $: applicants =
    selfId && !unsigned
      ? [
          { id: selfId, label: displayName($currentUser!) },
          ...mine
            .filter((h) => h !== id)
            .map((h) => ({ id: h, label: labelOf(h) })),
        ]
      : [];
  // What the address asks for: `?add=1` opens the add sheet, `?seat=<pot>`
  // adds that pot here, `?ask=<pot>` asks this pot to add that one.
  $: params = $page.url.searchParams;
  $: asking = params.get("ask") ?? "";
  let askedFor = "";
  $: if (asking && canApplyHere && askedFor !== `${id}:${asking}`) {
    askedFor = `${id}:${asking}`;
    sheet = "apply";
  }
  // Someone new who came to ask: signing in is the first half of asking.
  let offeredSignIn = "";
  $: if (asking && isHolon && !selfId && offeredSignIn !== id) {
    offeredSignIn = id;
    sheet = "signIn";
  }
  /** Asked to join before signing in: the request opens once they have. */
  let wantsToJoin = false;
  /** Signing in is the first half of asking: the sheet says what it is for. */
  $: joining = !selfId && isHolon && (!!asking || wantsToJoin);
  $: if (wantsToJoin && canApplyHere && askedFor !== `${id}:self`) {
    askedFor = `${id}:self`;
    wantsToJoin = false;
    sheet = "apply";
  }
  /** The pot takes requests to join (its inbox says): its invite link opens on asking. */
  let takes = true;
  /** Anyone signed in may resource any account but their own; a steward records what reached theirs. */
  $: canGive = !!selfId && !unsigned && (!own || steer);

  /** Asking this account for a seat makes sense when it is a holon that is not mine. */
  $: canApplyHere = isHolon && !!selfId && !unsigned && !own && !steer;

  /**
   * An imported project nobody has claimed yet, while its window is open:
   * the signed-in person may ask to steward it. Asked on the holon that
   * seats it; the key they sign with is the one approval seats.
   */
  $: claimHolder = node.kind === "project" ? seatingHolonOf(index, id) : null;
  $: canClaimProject =
    !!claimHolder &&
    isClaimWindowOpen(node) &&
    !!selfId &&
    !unsigned &&
    !own &&
    !steer;

  /** Something is here to take out. */
  $: claimable = statement.balances.length > 0;
  $: actions = [
    ...(canClaimProject
      ? [{ id: "claimProject", icon: "key", label: $t("action.claimProject") }]
      : []),
    // Shown when there is something to take; a seat nobody has claimed has
    // nobody to take anything out yet.
    ...(claimable && node.kind !== "placeholder"
      ? [
          {
            id: "claim",
            icon: "download",
            label: $t("action.claim"),
            main: true,
          },
        ]
      : []),
    {
      id: "fund",
      icon: "plus",
      label: $t("action.fund"),
      main: !claimable,
    },
    ...(canGive
      ? [{ id: "give", icon: "gift", label: $t("action.resource") }]
      : []),
    // Whoever runs it edits the split on this page; everyone else may read it.
    ...(isHolon && !steer
      ? [
          {
            id: "split",
            icon: "sliders",
            label: $t("action.split"),
            href: `/h/${encodeURIComponent(id)}/split`,
          },
        ]
      : []),
    ...(canApplyHere
      ? [
          {
            id: "apply",
            icon: asked ? "clock" : "send",
            label: asked
              ? $t("action.applied")
              : declined
                ? $t("action.applyAgain")
                : $t("action.apply"),
          },
        ]
      : own && node.kind !== "pot"
        ? [
            {
              id: "find",
              icon: "search",
              label: $t("action.findFunds"),
              href: searchHref("", "pots"),
            },
          ]
        : // Not signed in yet: asking starts with signing in.
          isHolon && !selfId
          ? [{ id: "apply", icon: "send", label: $t("action.apply") }]
          : []),
  ] as AccountAction[];

  const APPLICATION: Record<
    MyApplication["application"]["status"],
    MessageKey
  > = {
    pending: "apply.status.pending",
    approved: "apply.status.approved",
    declined: "apply.status.declined",
    withdrawn: "apply.status.withdrawn",
  };
  $: steered = new Set(steer ? [id] : []);
  /** The root the map opens on, when this is not it. */
  $: root = index.byId.get(index.graph.root) ?? null;
  /** A pot of mine nothing reaches yet: it is in no other pot's split. */
  $: unreached =
    steer &&
    isHolon &&
    node.kind !== "pot" &&
    !(node.share > 0) &&
    !!root &&
    root.id !== id;
  /** I run the root too: adding this pot to it is mine to do, in one tap. */
  let rootSteer = false;
  /** Bumped when the split was written from outside its editor. */
  let splitRead = 0;
  /**
   * Nothing comes in, nothing goes out, nothing is held: a pot just started.
   * What it has nothing to show for yet is folded away under one line.
   */
  $: fresh =
    isHolon &&
    !(index.out.get(id) ?? []).some((l) => l.local > 0) &&
    !(index.into.get(id) ?? []).length &&
    !statement.balances.length &&
    !statement.activity.length;
  /**
   * Whoever runs a pot builds it above; what it has received, been offered
   * and paid has nothing to say until something came in, and stays under
   * the same one line until then.
   */
  $: folded =
    fresh ||
    (steer &&
      isHolon &&
      !reading &&
      !readingResources &&
      !statement.balances.length &&
      !statement.activity.length &&
      !resources.received.length &&
      !resources.pending.length &&
      !resources.gifts.length &&
      !resources.offers.length);
  let rooting = false;
  async function rootHere() {
    rooting = true;
    try {
      // A look at the map as it begins here; home stays where it is.
      await openPot(id);
      await goto("/");
    } finally {
      rooting = false;
    }
  }
</script>

<header class="head" class:headless>
  {#if !headless}
    <p class="eyebrow">
      {#if own}{$t("account.yours")}{:else}<KindChip kind={node.kind} />{/if}
    </p>
    <div class="title">
      <h1>
        {own && node.label === node.id && $currentUser
          ? displayName($currentUser)
          : nameFor(node.id, node.label)}
      </h1>
      {#if steer && isHolon}
        <button
          class="edit"
          aria-label={$t("rename.title")}
          on:click={() => (sheet = "rename")}><Icon name="edit" /></button
        >
      {/if}
    </div>
  {/if}
  <p class="sub">
    {#if own}<KindChip kind={node.kind} />{/if}
    {#if node.kind !== "pot"}
      <span>
        {node.share > 0
          ? $t("party.ofPot", { pct: $pctOf(node.share) })
          : $t("party.unseated")}
      </span>
    {/if}
    {#if steer}<span class="badge">{$t("account.steward")}</span>{/if}
  </p>
  {#if node.description}
    <p class="about">{node.description}</p>
  {:else if steer && isHolon && !headless}
    <button class="more" on:click={() => (sheet = "rename")}
      ><Icon name="edit" />{$t("rename.addAbout")}</button
    >
  {/if}
</header>
{#if !headless && !own}<NamePrompt />{/if}

<!-- Said first, before anything is offered: whose this seat is not, yet. -->
{#if node.kind === "placeholder"}
  <p class="notice warn">{$t("party.placeholder")}</p>
{/if}
{#if node.unclaimedUntil}
  <p class="notice warn">
    {$t("party.unclaimed", {
      date: new Date(node.unclaimedUntil).toLocaleDateString($locale),
    })}
  </p>
{/if}

{#if unsigned && (own || isHolon)}
  <div class="notice warn relogin">
    <p>{$t("account.unsigned")}</p>
    {#if remembered}
      <!-- The key is still sealed on this device: its PIN brings it back. -->
      <LoginCard />
    {:else}
      <button class="btn small" on:click={() => (sheet = "signIn")}
        ><Icon name="key" />{$t("account.signInAgain")}</button
      >
    {/if}
  </div>
{/if}

{#if steer && isHolon}
  <!-- Building it, in the order the work goes: where the money goes, who is in it. -->
  {#if unreached && root}
    <div class="notice seat">
      <p>{$t("account.unreached", { pot: root.label })}</p>
      <a
        class="btn small"
        href="{hrefFor(root)}?{rootSteer ? 'seat' : 'ask'}={encodeURIComponent(
          id,
        )}"
        ><Icon name={rootSteer ? "plus" : "send"} />{rootSteer
          ? $t("account.addToPot", { pot: root.label })
          : $t("account.askPot", { pot: root.label })}</a
      >
    </div>
  {/if}

  <h2 class="section-title">{$t("account.goesTo")}</h2>
  {#key `${id}:${splitRead}`}
    <SplitEditor
      holon={id}
      adding={params.get("add") === "1"}
      seat={params.get("seat") ?? ""}
      on:saved={refresh}
    />
  {/key}

  <ApplicationsInbox
    fund={id}
    bind:open={takes}
    on:changed={() => {
      // An approval wrote the split: the editor above reads it again.
      splitRead += 1;
      refresh();
    }}
  />
  <InviteCard holon={id} name={nameFor(node.id, node.label)} taking={takes} />
  <KeysSection holon={id} on:changed={() => (splitRead += 1)} />
  <ProjectClaimsInbox holder={id} on:changed={refresh} />
  {#if queue.length}
    <h2 class="section-title">{$t("account.toPay")} · {queue.length}</h2>
    <ActivityList rows={queue} {steered} showParty on:changed={refresh} />
  {/if}

  <h2 class="section-title">{$t("account.money")}</h2>
{/if}

{#if statement.balances.length}
  <div class="balances">
    {#each statement.balances as balance, i (balance.unit)}
      <BalanceCard {balance} primary={i === 0} />
    {/each}
  </div>
{:else}
  <section class="card none" class:slim={steer && isHolon}>
    <p class="label">{$t("balance.available")}</p>
    <p class="figure" aria-busy={reading}>{reading ? "…" : "—"}</p>
    {#if reading}<p class="muted">{$t("fund.reading")}</p>{/if}
    {#if !reading}
      <p class="muted">
        {own ? $t("balance.noneOwn") : $t("balance.none")}
      </p>
    {/if}
  </section>
{/if}
{#if statement.partial}
  <p class="muted partial">{$t("balance.partial")}</p>
{/if}

{#if declined}
  <!-- The answer is on the page, not behind the button that asked. -->
  <p class="notice warn answer" role="status">
    {$t("apply.declinedHere", {
      fund: nameFor(node.id, node.label),
    })}
    {#if declined.reason}<q>{declined.reason}</q>{/if}
  </p>
{/if}

<ActionRow
  {actions}
  onAct={(act) => {
    if (act === "give") offer = null;
    if (act === "apply" && !selfId) {
      wantsToJoin = true;
      sheet = "signIn";
      return;
    }
    if (
      act === "claim" ||
      act === "fund" ||
      act === "apply" ||
      act === "give" ||
      act === "claimProject"
    )
      sheet = act;
  }}
/>

{#if canGive}
  <p class="muted acts-hint">{$t("action.payGiveHint")}</p>
{/if}

{#if own || node.kind === "person" || node.payout}
  <h2 class="section-title">{$t("wallet.title")}</h2>
  <WalletCard
    party={id}
    rest={node.rest}
    editable={acting || steer}
    figures={false}
    on:saved={(e) => (payout = e.detail)}
  />
{/if}

{#if applications.length}
  <h2 class="section-title">{$t("account.applications")}</h2>
  <ul class="apps">
    {#each applications as a (a.fund)}
      {@const fund = index.byId.get(a.fund)}
      <li>
        <svelte:element
          this={fund ? "a" : "span"}
          class="app"
          href={fund ? hrefFor(fund) : undefined}
        >
          <span class="who">
            <b>{fund?.label ?? a.fund}</b>
            <i
              >{new Date(a.application.createdAt * 1000).toLocaleDateString(
                $locale,
              )}{#if a.application.reason}
                · {a.application.reason}{/if}</i
            >
          </span>
          <span class="status {a.application.status}"
            >{$t(APPLICATION[a.application.status])}</span
          >
        </svelte:element>
      </li>
    {/each}
  </ul>
{/if}

<!-- A pot just started has nothing to show below: one line holds it all. -->
<svelte:element
  this={folded ? "details" : "div"}
  class={folded ? "later" : undefined}
>
  {#if folded}
    <summary
      ><Icon name="chevron-down" />{$t("account.moreAbout", {
        name: nameFor(node.id, node.label),
      })}</summary
    >
  {/if}

  <ResourcesSection
    {index}
    {id}
    ctx={resources}
    reading={readingResources}
    {steer}
    {canGive}
    {own}
    on:give={(e) => {
      offer = e.detail;
      sheet = "give";
    }}
    on:offer={(e) => {
      offer = e.detail;
      sheet = "offer";
    }}
    on:changed={() => void readResources(true)}
  />

  <TraceCard {index} {id} {resources} />

  {#if statement.activity.length}
    <h2 class="section-title">{$t("account.activity")}</h2>
    <ActivityList rows={statement.activity} on:changed={refresh} />
  {/if}

  <PartyScreen {index} {id} {own} bare recipientsList={!(steer && isHolon)}>
    <a slot="after-sources" class="more" href={searchHref("", "pots")}
      ><Icon name="search" />{own || steer
        ? $t("account.findMore")
        : $t("account.browseFunds")}</a
    >
    <svelte:fragment slot="after-recipients">
      {#if isHolon && !steer}
        <a class="more" href="/h/{encodeURIComponent(id)}/split"
          ><Icon name="sliders" />{$t("account.viewSplit")}</a
        >
      {/if}
      {#if steer && isHolon && id !== $pots.shown}
        <button class="more" disabled={rooting} on:click={rootHere}
          ><Icon name="flow" />{$t("account.rootHere")}</button
        >
      {/if}
    </svelte:fragment>
  </PartyScreen>
</svelte:element>

{#if sheet === "rename"}
  <RenameSheet {node} on:close={() => (sheet = "none")} />
{:else if sheet === "signIn"}
  <!-- Signing in may already have opened what was asked for: leave that be. -->
  <SignInSheet
    start={unsigned ? "import" : undefined}
    title={joining
      ? $t("apply.title", { fund: nameFor(node.id, node.label) })
      : ""}
    lead={joining ? $t("login.toJoinLead") : ""}
    on:close={() => {
      if (sheet === "signIn") sheet = "none";
      if (!selfId) wantsToJoin = false;
    }}
  />
{/if}

{#if sheet === "claim"}
  <ClaimSheet
    party={id}
    {statement}
    own={acting}
    {payout}
    on:payout={(e) => (payout = e.detail)}
    on:changed={refresh}
    on:close={() => (sheet = "none")}
  />
{:else if sheet === "fund"}
  <FundSheet
    {node}
    {steer}
    on:changed={refresh}
    on:close={() => (sheet = "none")}
  />
{:else if sheet === "give"}
  <GiveSheet
    to={node}
    givers={applicants}
    offers={resources.offers}
    {offer}
    {steer}
    on:changed={() => void readResources(true)}
    on:close={() => (sheet = "none")}
  />
{:else if sheet === "offer"}
  <OfferSheet
    holon={node}
    {offer}
    on:changed={() => void readResources(true)}
    on:close={() => (sheet = "none")}
  />
{:else if sheet === "claimProject" && claimHolder && selfId}
  <ClaimProjectSheet
    project={node}
    holder={claimHolder}
    party={selfId}
    partyName={$currentUser ? displayName($currentUser) : ""}
    on:changed={refresh}
    on:close={() => (sheet = "none")}
  />
{:else if sheet === "apply"}
  <ApplySheet
    fund={node}
    {applicants}
    preferred={applicants.some((a) => a.id === asking)
      ? asking
      : (mine.find((h) => h !== id) ?? "")}
    on:changed={refresh}
    on:close={() => (sheet = "none")}
  />
{/if}

<style>
  .head {
    display: grid;
    gap: 4px;
    margin-bottom: 14px;
  }
  .head.headless {
    margin-top: 14px;
  }
  .eyebrow {
    font-size: 0.78rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .head h1 {
    font-size: 1.9rem;
    line-height: 1.12;
    letter-spacing: -0.01em;
    overflow-wrap: anywhere;
    /* A name as long as it may be still leaves the page in sight. */
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .title {
    display: flex;
    align-items: flex-start;
    gap: 4px;
  }
  .title h1 {
    flex: 1 1 auto;
    min-width: 0;
  }
  .edit {
    flex: 0 0 auto;
    width: 44px;
    height: 44px;
    margin-top: -4px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 999px;
    font-size: 1.1rem;
    color: var(--muted);
  }
  .none.slim {
    grid-template-columns: 1fr auto;
    align-items: baseline;
    padding: 12px 16px;
  }
  .none.slim .figure {
    font-size: 1.3rem;
  }
  .none.slim .muted {
    grid-column: 1 / -1;
    font-size: 0.86rem;
  }
  .later {
    margin-top: 18px;
  }
  .later summary {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    list-style: none;
    cursor: pointer;
    font-weight: 700;
    font-size: 0.9rem;
    color: var(--ink-soft);
  }
  .later summary::-webkit-details-marker {
    display: none;
  }
  .sub {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    font-size: 0.9rem;
    font-weight: 600;
    color: var(--ink-soft);
  }
  .badge {
    padding: 2px 9px;
    border-radius: 999px;
    background: var(--teal);
    color: var(--on-teal);
    font-size: 0.74rem;
    font-weight: 700;
  }
  .balances {
    display: grid;
    gap: 10px;
  }
  .none {
    display: grid;
    gap: 4px;
    padding: 16px;
  }
  .none .label {
    font-size: 0.8rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .none .figure {
    font-size: 2.4rem;
    font-weight: 800;
    line-height: 1.15;
  }
  .relogin {
    display: grid;
    gap: 8px;
    justify-items: start;
    margin-top: 12px;
  }
  .relogin .small {
    min-height: 40px;
    padding: 0 14px;
    font-size: 0.86rem;
  }
  .seat {
    display: grid;
    gap: 8px;
    justify-items: start;
    margin-top: 12px;
  }
  .seat .small {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 40px;
    padding: 0 14px;
    font-size: 0.86rem;
  }
  button.more {
    border: 0;
    background: none;
    padding: 0;
    font: inherit;
    font-weight: 700;
    font-size: 0.9rem;
  }
  .partial {
    font-size: 0.82rem;
    margin-top: 6px;
  }
  .more {
    /* One link per line: two in a row read as one sentence. */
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
  .answer {
    margin-top: 12px;
    overflow-wrap: anywhere;
  }
  .answer q {
    display: block;
    margin-top: 4px;
    font-weight: 600;
  }
  .acts-hint {
    font-size: 0.8rem;
    text-align: center;
    margin: 2px 0 6px;
  }
  .about {
    margin-top: 10px;
    font-size: 0.95rem;
    line-height: 1.45;
    color: var(--ink-soft);
    overflow-wrap: anywhere;
  }
</style>
