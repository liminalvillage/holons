<script lang="ts">
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // Vouchers — what an organization issues, and how people and partner
  // organizations exchange them.
  //
  //   WALLET   my vouchers (and this organization's), every issuer this board
  //            can see; give some to a colleague or a partner, or redeem.
  //   ISSUE    this organization's own vouchers: declare one, issue it to
  //            people or partner organizations, approve and serve redemptions.
  //   SWAPS    the market: "10 MEAL for 8 FUEL"; take an offer, complete yours.
  //
  // Meaning lives in `@holons/core/vouchers`: a voucher is a Flows unit —
  // issue = directed mint, give = transfer, redeem = claim — all in the
  // issuer's signed logs. This board arranges it and appends the entries.
  import { getContext, onDestroy } from "svelte";
  import type { HoloSphere } from "holosphere";
  import { ID } from "../../dashboard/store";
  import { telegramUser } from "$lib/stores/telegram";
  import { nostrPublicKey } from "$lib/stores/nostr";
  import { nameMap as knownNames, resolvedName, resolveNames } from "$lib/stores/nameResolver";
  import { getFederationSnapshot } from "@holons/core/federation";
  import { listOrgMembers } from "@holons/core/org";
  import { buildClaimVerdict, buildPayout, FLOW_CLAIMS_LENS, type Claim } from "@holons/core/flows";
  import {
    REDEEM_MEMO,
    VOUCHERS_LENS,
    VOUCHER_SWAPS_LENS,
    appendVoucherMove,
    balanceOf,
    buildSwap,
    buildVoucherDef,
    canIssue,
    giveVoucher,
    holdingsOf,
    issueVoucher,
    loadVoucherMarket,
    redeemVoucher,
    swapLeg,
    voucherPartyOf,
    type SwapState,
    type VoucherDef,
    type VoucherLedger,
    type VoucherMarket,
    type VoucherSwap,
  } from "@holons/core/vouchers";
  import PillSwitch from "../flows/PillSwitch.svelte";
  import TitleBar from "../shared/TitleBar.svelte";
  import Sheet from "../flows/Sheet.svelte";
  import "./board.css";

  const holosphere = getContext("holosphere") as HoloSphere & { currentPubkey?: string };

  type Panel = "wallet" | "issue" | "swaps";
  const PANELS = [
    { id: "wallet", label: "Wallet", glyph: "👛" },
    { id: "issue", label: "Issue", glyph: "✦" },
    { id: "swaps", label: "Swaps", glyph: "⇄" },
  ];
  let panel: Panel = "wallet";

  $: selfId = $telegramUser ? String($telegramUser.id) : ($nostrPublicKey ?? null);
  $: selfName = $telegramUser
    ? [$telegramUser.first_name, $telegramUser.last_name].filter(Boolean).join(" ") || $telegramUser.username
    : undefined;

  // ── Data ────────────────────────────────────────────────────────────────
  const MAX_PARTNERS = 12;
  let holonID = "";
  let loading = true;
  let error = "";
  let market: VoucherMarket = { ledgers: [], swaps: [] };
  let partners: string[] = [];
  let partnerNames: Record<string, string> = {};
  /** People of this holon: its `users` lens, and (an organization) the keys its members log seats. */
  let people: { id: string; name: string; key?: string }[] = [];
  let seq = 0;

  async function load(id: string) {
    const mine = ++seq;
    try {
      const [fed, users, seated] = await Promise.all([
        getFederationSnapshot(holosphere, id).catch(() => null),
        (holosphere.getAll(id, "users") as Promise<unknown[]>).catch(() => []),
        listOrgMembers(holosphere, id).catch(() => []),
      ]);
      const ps = (fed?.federated ?? []).slice(0, MAX_PARTNERS);
      const m = await loadVoucherMarket(holosphere, id, ps);
      if (mine !== seq || id !== holonID) return;
      partners = ps;
      partnerNames = fed?.partnerNames ?? {};
      people = [
        ...((users ?? []) as { id?: unknown; first_name?: string; last_name?: string; username?: string }[])
          .filter((u) => u && u.id != null)
          .map((u) => ({ id: String(u.id), name: [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username || String(u.id) })),
        ...seated.map((m) => ({ id: m.pubkey, key: m.pubkey, name: "" })),
      ];
      resolveNames(seated.map((m) => m.pubkey));
      market = m;
      const ids = new Set<string>();
      for (const l of m.ledgers) for (const pos of l.book) for (const h of pos.holders) ids.add(h.party);
      for (const s of m.swaps) ids.add(s.swap.maker);
      resolveNames([...ids]);
    } catch (err) {
      if (mine === seq) error = err instanceof Error ? err.message : String(err);
    } finally {
      if (mine === seq) loading = false;
    }
  }

  function bind(id: string) {
    holonID = id;
    market = { ledgers: [], swaps: [] };
    loading = true;
    error = "";
    void load(id);
  }
  $: if ($ID && $ID !== holonID) bind($ID);
  const timer = setInterval(() => holonID && void load(holonID), 45_000);
  onDestroy(() => clearInterval(timer));

  // ── Derived ─────────────────────────────────────────────────────────────
  $: own = market.ledgers.find((l) => l.issuer === holonID) ?? null;
  $: iIssue = !!own && canIssue(own, holosphere.currentPubkey);
  /** The party my key acts for in an issuer's logs (what a give must name); my login id as a fallback. */
  const meIn = (l: VoucherLedger | null | undefined): string | null => (l ? voucherPartyOf(l, holosphere.currentPubkey) : null) ?? selfId;
  $: me = meIn(own);
  // Everyone who can receive here, as the party the logs know them by; one row per party.
  $: members = (() => {
    const out = new Map<string, { id: string; name: string }>();
    for (const p of people) {
      const id = p.key && own ? (voucherPartyOf(own, p.key) ?? p.key) : p.id;
      if (!out.has(id)) out.set(id, { id, name: id === holonID ? "This organization" : p.name || resolvedName(p.key ?? id, $knownNames) });
    }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  })();
  // Before the first declaration there is no ledger yet: an ambassador may still start one.
  $: mayDeclare = iIssue || !own;
  $: allDefs = market.ledgers.flatMap((l) => l.defs);
  $: myHoldings = selfId
    ? market.ledgers.flatMap((l) => {
        const party = meIn(l);
        // A founder's key acts for the organization itself: those show under the organization.
        return party && party !== holonID ? holdingsOf(l.book, party).map((h) => ({ ...h, ledger: l, party })) : [];
      })
    : [];
  $: orgHoldings = market.ledgers.flatMap((l) => holdingsOf(l.book, holonID).map((h) => ({ ...h, ledger: l })));

  const nameOf = (id: string) => (id === holonID ? "This organization" : partnerNames[id] || resolvedName(id, $knownNames));
  const issuerName = (id: string) => (id === holonID ? "Us" : partnerNames[id] || resolvedName(id, $knownNames));
  const n = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  const faceText = (d: VoucherDef) => (d.faceValue ? `${n(d.faceValue)} ${String(d.currency ?? "").toUpperCase()} each` : "");
  const defOf = (issuer: string, unit: string) => allDefs.find((d) => d.issuer === issuer && d.unit === unit) ?? null;
  const ledgerOf = (issuer: string) => market.ledgers.find((l) => l.issuer === issuer) ?? null;

  // Redemptions this organization still has to approve or serve.
  $: redemptions = own?.claims
    ? own.claims.folded.claims.filter(
        (c: Claim) => own!.defs.some((d) => d.unit === c.unit) && String(c.memo ?? "").startsWith(REDEEM_MEMO) && (c.status === "pending" || c.status === "approved"),
      )
    : [];

  // ── Writes ──────────────────────────────────────────────────────────────
  let busy = false;
  let flash = "";
  let actionError = "";

  async function run(label: string, fn: () => Promise<unknown>) {
    if (busy) return;
    busy = true;
    actionError = "";
    try {
      await fn();
      flash = label;
      setTimeout(() => (flash = ""), 3000);
      await load(holonID);
      return true;
    } catch (err) {
      actionError = err instanceof Error ? err.message : String(err);
      return false;
    } finally {
      busy = false;
    }
  }

  // Recipients: people here, and partner organizations.
  $: recipients = [
    ...members.map((m) => ({ id: m.id, label: m.name, kind: "person" })),
    ...partners.map((p) => ({ id: p, label: `${partnerNames[p] || p} (organization)`, kind: "org" })),
  ];

  // Give / redeem sheet
  let moveOpen: null | { mode: "give" | "redeem"; def: VoucherDef; from: string; balance: number } = null;
  let mTo = "";
  let mAmount = "";
  let mMemo = "";
  function openMove(mode: "give" | "redeem", def: VoucherDef, from: string, balance: number) {
    moveOpen = { mode, def, from, balance };
    mTo = "";
    mAmount = "";
    mMemo = "";
    actionError = "";
  }
  async function submitMove() {
    if (!moveOpen) return;
    const { mode, def, from, balance } = moveOpen;
    const amount = Number(String(mAmount).replace(",", "."));
    const ok = await run(mode === "give" ? "Given" : "Redemption requested", async () => {
      const move =
        mode === "give"
          ? giveVoucher(def, { from, to: mTo.trim(), amount, memo: mMemo.trim() || undefined, balance })
          : redeemVoucher(def, { holder: from, amount, memo: mMemo.trim() || undefined, balance });
      await appendVoucherMove(holosphere as never, move);
    });
    if (ok) moveOpen = null;
  }

  // Declare sheet
  let declareOpen = false;
  let dUnit = "";
  let dName = "";
  let dFace = "";
  let dCurrency = "EUR";
  let dExpires = "";
  let dDesc = "";
  function openDeclare() {
    declareOpen = true;
    dUnit = dName = dFace = dExpires = dDesc = "";
    dCurrency = "EUR";
    actionError = "";
  }
  async function submitDeclare() {
    const ok = await run("Voucher declared", async () => {
      const def = buildVoucherDef({
        unit: dUnit,
        name: dName,
        issuer: holonID,
        faceValue: dFace ? Number(String(dFace).replace(",", ".")) : null,
        currency: dFace ? dCurrency : null,
        expiresOn: dExpires || null,
        description: dDesc,
        createdBy: me ?? undefined,
      });
      if (own?.defs.some((d) => d.unit === def.unit)) throw new Error(`${def.unit} already exists.`);
      await holosphere.put(holonID, VOUCHERS_LENS, def);
    });
    if (ok) declareOpen = false;
  }

  // Issue sheet
  let issueOpen: VoucherDef | null = null;
  let iTo = "";
  let iEveryone = false;
  let iAmount = "";
  let iMemo = "";
  function openIssue(def: VoucherDef) {
    issueOpen = def;
    iTo = "";
    iEveryone = false;
    iAmount = "";
    iMemo = "";
    actionError = "";
  }
  async function submitIssue() {
    if (!issueOpen) return;
    const def = issueOpen;
    const amount = Number(String(iAmount).replace(",", "."));
    const targets = iEveryone ? members.map((m) => m.id) : [iTo.trim()];
    const ok = await run(`Issued to ${targets.length === 1 ? nameOf(targets[0]) : `${targets.length} people`}`, async () => {
      if (!targets.length || !targets[0]) throw new Error("Issue to whom?");
      const moves = targets.map((to) => issueVoucher(def, { to, amount, memo: iMemo.trim() || undefined }));
      for (const m of moves) await appendVoucherMove(holosphere as never, m);
    });
    if (ok) issueOpen = null;
  }

  async function judge(c: Claim, verdict: "attest" | "dispute") {
    await run(verdict === "attest" ? "Approved" : "Disputed", async () => {
      const a = buildClaimVerdict(c.id, verdict);
      await holosphere.append(holonID, FLOW_CLAIMS_LENS, a.item, { refs: a.refs });
    });
  }
  async function serve(c: Claim) {
    await run("Marked served", async () => {
      const a = buildPayout({ claimId: c.id, party: c.party, amount: c.amount, unit: c.unit, memo: "voucher served" });
      await holosphere.append(holonID, FLOW_CLAIMS_LENS, a.item, { refs: a.refs });
    });
  }

  // ── Swaps ───────────────────────────────────────────────────────────────
  let swapOpen = false;
  let sAs = "me";
  let sGive = "";
  let sGiveAmount = "";
  let sWant = "";
  let sWantAmount = "";
  let sNote = "";
  const key = (d: { issuer: string; unit: string }) => `${d.issuer}|${d.unit}`;
  // What the maker can offer: their holdings, or (as the organization) its own vouchers.
  $: giveChoices =
    sAs === "org" ? (own?.defs ?? []).map((d) => ({ def: d, balance: null as number | null })) : myHoldings.map((h) => ({ def: h.def, balance: h.balance as number | null }));
  function openSwap() {
    swapOpen = true;
    sAs = "me";
    sGive = sWant = sGiveAmount = sWantAmount = sNote = "";
    actionError = "";
  }
  async function submitSwap() {
    const give = giveChoices.find((c) => key(c.def) === sGive);
    const want = allDefs.find((d) => key(d) === sWant);
    const ok = await run("Swap posted", async () => {
      if (!give || !want) throw new Error("Pick both vouchers.");
      const amount = Number(String(sGiveAmount).replace(",", "."));
      if (give.balance != null && amount > give.balance + 0.005) throw new Error(`You hold ${n(give.balance)} ${give.def.unit}.`);
      const maker = sAs === "org" ? holonID : (meIn(ledgerOf(give.def.issuer)) ?? selfId!);
      const swap = buildSwap({
        maker,
        makerName: sAs === "org" ? undefined : selfName,
        give: { issuer: give.def.issuer, unit: give.def.unit, amount },
        want: { issuer: want.issuer, unit: want.unit, amount: Number(String(sWantAmount).replace(",", ".")) },
        note: sNote,
      });
      await holosphere.put(holonID, VOUCHER_SWAPS_LENS, swap);
    });
    if (ok) swapOpen = false;
  }

  /** Who I can act as on a swap: myself, or this organization when I issue for it. */
  function actingAs(party: string): boolean {
    return party === selfId || party === me || market.ledgers.some((l) => meIn(l) === party) || (party === holonID && iIssue);
  }

  function takeOptions(swap: VoucherSwap): { party: string; label: string; balance: number | null }[] {
    const out: { party: string; label: string; balance: number | null }[] = [];
    const ledger = ledgerOf(swap.want.issuer);
    const party = meIn(ledger);
    if (party && swap.maker !== party && ledger) {
      const bal = balanceOf(ledger.book, swap.want.issuer, swap.want.unit, party);
      if (bal + 0.005 >= swap.want.amount) out.push({ party, label: "Take it", balance: bal });
    }
    if (iIssue && swap.maker !== holonID && swap.want.issuer === holonID) out.push({ party: holonID, label: "Take for the organization", balance: null });
    return out;
  }

  async function take(swap: VoucherSwap, party: string, balance: number | null) {
    const def = defOf(swap.want.issuer, swap.want.unit);
    if (!def) return;
    const what = `${n(swap.want.amount)} ${swap.want.unit} for ${n(swap.give.amount)} ${swap.give.unit}`;
    if (!confirm(`Give ${what}? The other side then completes the swap.`)) return;
    await run("Swap taken", async () => {
      await appendVoucherMove(holosphere as never, swapLeg(swap, { side: "taker", party, def, balance }));
    });
  }

  async function complete(swap: VoucherSwap, state: SwapState) {
    const def = defOf(swap.give.issuer, swap.give.unit);
    if (!def || !state.taker) return;
    const ledger = ledgerOf(swap.give.issuer);
    const balance = swap.maker === swap.give.issuer || !ledger ? null : balanceOf(ledger.book, swap.give.issuer, swap.give.unit, swap.maker);
    await run("Swap settled", async () => {
      await appendVoucherMove(holosphere as never, swapLeg(swap, { side: "maker", party: swap.maker, counterparty: state.taker, def, balance }));
    });
  }

  async function cancelSwap(swap: VoucherSwap) {
    if (!confirm("Withdraw this swap offer?")) return;
    await run("Swap withdrawn", () => holosphere.put(holonID, VOUCHER_SWAPS_LENS, { ...swap, cancelled: true }));
  }

  const SWAP_STATUS: Record<string, { label: string; tone: string }> = {
    open: { label: "Open", tone: "" },
    taken: { label: "Taken — awaiting maker", tone: "warn" },
    settled: { label: "Settled", tone: "muted" },
    cancelled: { label: "Withdrawn", tone: "muted" },
  };
  $: visibleSwaps = market.swaps.filter((s) => s.state.status !== "cancelled" || actingAs(s.swap.maker));
</script>

<div class="corp-board">
  <!-- The panel's main action sits in the header, like + New purchase and
       + Add item on the other boards. -->
  <TitleBar title="Vouchers">
    <svelte:fragment slot="actions">
      {#if panel === "issue" && mayDeclare}
        <button type="button" class="primary" on:click={openDeclare}>+ Declare a voucher</button>
      {:else if panel === "swaps" && selfId && (myHoldings.length || iIssue)}
        <!-- Hidden, not greyed out, when there is nothing to offer: the empty
             state below says how to get there. -->
        <button type="button" class="primary" on:click={openSwap}>+ Offer a swap</button>
      {/if}
    </svelte:fragment>
  </TitleBar>

  <nav class="tabs">
    <PillSwitch options={PANELS} value={panel} onChange={(id) => (panel = id as Panel)} label="Which panel" stretch />
  </nav>

  {#if error}<p class="error">{error}</p>{/if}
  {#if flash}<p class="chip" role="status">{flash}</p>{/if}
  {#if actionError && !moveOpen && !declareOpen && !issueOpen && !swapOpen}<p class="error">{actionError}</p>{/if}

  {#if loading && !market.ledgers.length}
    <p class="empty">Reading vouchers…</p>
  {:else if panel === "wallet"}
    {#if !selfId}
      <p class="empty">Sign in to see your vouchers.</p>
    {:else if !myHoldings.length && !orgHoldings.length}
      <p class="empty">
        You hold no vouchers yet.
        {#if allDefs.length}{allDefs.length === 1 ? "One kind of voucher exists" : `${allDefs.length} kinds of voucher exist`} here; they reach you when an ambassador issues one to you or someone gives you theirs.{/if}
      </p>
    {:else}
      {#if myHoldings.length}
        <div class="section-label">Mine</div>
        <ul class="cards">
          {#each myHoldings as h (key(h.def))}
            <li class="card">
              <div class="card-head">
                <div>
                  <h3>{h.def.name} <span class="chip muted">{h.def.unit}</span></h3>
                  <div class="meta">
                    <span>issued by {issuerName(h.def.issuer)}</span>
                    {#if faceText(h.def)}<span>{faceText(h.def)}</span>{/if}
                    {#if h.def.expiresOn}<span>valid until {h.def.expiresOn}</span>{/if}
                  </div>
                </div>
                <span class="big">{n(h.balance)}</span>
              </div>
              {#if h.expired}
                <p class="note"><span class="chip bad">Expired</span></p>
              {:else}
                <div class="row-actions">
                  <button type="button" class="primary" on:click={() => openMove("redeem", h.def, h.party, h.balance)}>Redeem</button>
                  <button type="button" class="ghost" on:click={() => openMove("give", h.def, h.party, h.balance)}>Give</button>
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
      {#if orgHoldings.length}
        <div class="section-label">Held by this organization</div>
        <ul class="cards">
          {#each orgHoldings as h (key(h.def))}
            <li class="card">
              <div class="card-head">
                <div>
                  <h3>{h.def.name} <span class="chip muted">{h.def.unit}</span></h3>
                  <div class="meta"><span>issued by {issuerName(h.def.issuer)}</span>{#if faceText(h.def)}<span>{faceText(h.def)}</span>{/if}</div>
                </div>
                <span class="big">{n(h.balance)}</span>
              </div>
              {#if h.expired}
                <p class="note"><span class="chip bad">Expired</span></p>
              {:else if meIn(h.ledger) === holonID}
                <div class="row-actions">
                  <button type="button" class="primary" on:click={() => openMove("redeem", h.def, holonID, h.balance)}>Redeem</button>
                  <button type="button" class="ghost" on:click={() => openMove("give", h.def, holonID, h.balance)}>Give</button>
                </div>
              {:else}
                <p class="note">The organization passes these on through the issuer's logs once the issuer pins it as a partner.</p>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  {:else if panel === "issue"}
    {#if !own || !own.defs.length}
      <p class="empty">
        This organization issues no vouchers yet. Declare one — a lunch voucher, a gift card, a partner discount — then issue it to people
        or partner organizations.
      </p>
    {:else}
      {#if !iIssue}
        <p class="note">Only the organization's ambassadors can issue and serve vouchers.</p>
      {/if}
      <ul class="cards">
        {#each own.book as pos (pos.def.unit)}
          <li class="card">
            <div class="card-head">
              <div>
                <h3>{pos.def.name} <span class="chip muted">{pos.def.unit}</span></h3>
                <div class="meta">
                  {#if faceText(pos.def)}<span>{faceText(pos.def)}</span>{/if}
                  {#if pos.def.expiresOn}<span>valid until {pos.def.expiresOn}</span>{/if}
                  {#if pos.def.description}<span>{pos.def.description}</span>{/if}
                </div>
              </div>
              {#if pos.expired}<span class="chip bad">Expired</span>{/if}
            </div>
            <div class="stats">
              <div class="stat"><span class="k">Issued</span><span class="num">{n(pos.issued)}</span></div>
              <div class="stat"><span class="k">Redeemed</span><span class="num">{n(pos.redeemed)}</span></div>
              <div class="stat"><span class="k">Outstanding</span><span class="num">{n(pos.outstanding)}</span></div>
              {#if pos.def.faceValue}
                <div class="stat"><span class="k">Liability</span><span class="num">{n(pos.outstanding * pos.def.faceValue)} {String(pos.def.currency).toUpperCase()}</span></div>
              {/if}
            </div>
            {#if iIssue && !pos.expired}
              <div class="row-actions"><button type="button" class="primary" on:click={() => openIssue(pos.def)}>Issue</button></div>
            {/if}
            {#if pos.holders.length}
              <details>
                <summary class="note">Holders ({pos.holders.filter((h) => h.balance > 0).length})</summary>
                <table>
                  <thead><tr><th>Holder</th><th class="r">Balance</th><th class="r">Redeemed</th></tr></thead>
                  <tbody>
                    {#each pos.holders as h (h.party)}
                      <tr><td>{nameOf(h.party)}</td><td class="r">{n(h.balance)}</td><td class="r">{n(h.redeemed)}</td></tr>
                    {/each}
                  </tbody>
                </table>
              </details>
            {/if}
          </li>
        {/each}
      </ul>

      {#if redemptions.length}
        <div class="section-label">Redemptions to approve or serve</div>
        <ul class="cards">
          {#each redemptions as c (c.id)}
            <li class="card">
              <div class="card-head">
                <div>
                  <h3>{nameOf(c.party)} redeems {n(c.amount)} {c.unit}</h3>
                  <div class="meta">
                    <span>{new Date(c.createdAt * 1000).toLocaleString()}</span>
                    {#if c.memo && c.memo !== REDEEM_MEMO}<span>{c.memo.replace(`${REDEEM_MEMO}: `, "")}</span>{/if}
                  </div>
                </div>
                <span class="chip {c.status === 'pending' ? 'warn' : ''}">{c.status === "pending" ? "Awaiting approval" : "Approved — to serve"}</span>
              </div>
              {#if iIssue}
                <div class="row-actions">
                  {#if c.status === "pending"}
                    <button type="button" class="primary" disabled={busy} on:click={() => judge(c, "attest")}>Approve</button>
                    <button type="button" class="danger" disabled={busy} on:click={() => judge(c, "dispute")}>Dispute</button>
                  {:else}
                    <button type="button" class="primary" disabled={busy} on:click={() => serve(c)}>Mark served</button>
                  {/if}
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  {:else}
    {#if !visibleSwaps.length}
      <p class="empty">
        No swaps on offer.
        {#if selfId && !myHoldings.length && !iIssue}Once you hold vouchers you can offer some for another kind.{:else}Offer some of your vouchers for another kind.{/if}
      </p>
    {:else}
      <ul class="cards">
        {#each visibleSwaps as { swap, state } (swap.id)}
          <li class="card">
            <div class="card-head">
              <div>
                <h3 class="num">
                  {n(swap.give.amount)} {swap.give.unit}
                  <span class="sub" style="display:inline">for</span>
                  {n(swap.want.amount)} {swap.want.unit}
                </h3>
                <div class="meta">
                  <span>offered by {swap.makerName || nameOf(swap.maker)}</span>
                  <span>{swap.give.unit} from {issuerName(swap.give.issuer)} · {swap.want.unit} from {issuerName(swap.want.issuer)}</span>
                  {#if state.taker}<span>taken by {nameOf(state.taker)}</span>{/if}
                </div>
                {#if swap.note}<p class="note">{swap.note}</p>{/if}
              </div>
              <span class="chip {SWAP_STATUS[state.status].tone}">{SWAP_STATUS[state.status].label}</span>
            </div>
            <div class="row-actions">
              {#if state.status === "open"}
                {#each takeOptions(swap) as opt (opt.party)}
                  <button type="button" class="primary" disabled={busy} on:click={() => take(swap, opt.party, opt.balance)}>{opt.label}</button>
                {/each}
                {#if actingAs(swap.maker)}
                  <button type="button" class="ghost" disabled={busy} on:click={() => cancelSwap(swap)}>Withdraw</button>
                {/if}
              {:else if state.status === "taken" && actingAs(swap.maker)}
                <button type="button" class="primary" disabled={busy} on:click={() => complete(swap, state)}>
                  Complete: give {n(swap.give.amount)} {swap.give.unit} to {nameOf(state.taker ?? "")}
                </button>
              {/if}
            </div>
            {#if state.extraTakers.length && actingAs(swap.maker)}
              <p class="note">Also taken by {state.extraTakers.map(nameOf).join(", ")} after the first taker — give their vouchers back.</p>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</div>

{#if moveOpen}
  <Sheet title={moveOpen.mode === "give" ? `Give ${moveOpen.def.name}` : `Redeem ${moveOpen.def.name}`} on:close={() => (moveOpen = null)}>
    <div class="corp-sheet">
      <p class="sub">
        You hold {n(moveOpen.balance)} {moveOpen.def.unit}.
        {moveOpen.mode === "redeem" ? `${issuerName(moveOpen.def.issuer)} approves and serves the redemption.` : ""}
      </p>
      {#if moveOpen.mode === "give"}
        <label class="field">
          <span class="k">To</span>
          <select bind:value={mTo}>
            <option value="">Choose…</option>
            {#each recipients.filter((r) => r.id !== moveOpen?.from) as r (r.id)}<option value={r.id}>{r.label}</option>{/each}
          </select>
        </label>
      {/if}
      <label class="field">
        <span class="k">How many</span>
        <input type="number" inputmode="decimal" min="0" step="any" bind:value={mAmount} />
      </label>
      <label class="field">
        <span class="k">Note</span>
        <input type="text" bind:value={mMemo} maxlength="120" placeholder={moveOpen.mode === "redeem" ? "Canteen, Tuesday" : "Thanks for covering"} />
      </label>
      {#if actionError}<p class="error">{actionError}</p>{/if}
    </div>
    <svelte:fragment slot="actions">
      <button type="button" class="ghost" on:click={() => (moveOpen = null)}>Cancel</button>
      <button type="button" class="primary" on:click={submitMove} disabled={busy || !mAmount || (moveOpen.mode === "give" && !mTo)}>
        {busy ? "Saving…" : moveOpen.mode === "give" ? "Give" : "Redeem"}
      </button>
    </svelte:fragment>
  </Sheet>
{/if}

{#if declareOpen}
  <Sheet title="Declare a voucher" on:close={() => (declareOpen = false)}>
    <div class="corp-sheet">
      <p class="sub">A voucher is a unit this organization promises to honor. Declaring it issues nothing yet.</p>
      <div class="grid2">
        <label class="field">
          <span class="k">Code</span>
          <!-- svelte-ignore a11y_autofocus -->
          <input type="text" bind:value={dUnit} maxlength="12" placeholder="MEAL" autofocus style="text-transform:uppercase" />
        </label>
        <label class="field">
          <span class="k">Name</span>
          <input type="text" bind:value={dName} maxlength="60" placeholder="Lunch voucher" />
        </label>
      </div>
      <div class="grid2">
        <label class="field">
          <span class="k">Face value (optional)</span>
          <input type="number" inputmode="decimal" min="0" step="any" bind:value={dFace} placeholder="8" />
        </label>
        <label class="field">
          <span class="k">Currency</span>
          <input type="text" bind:value={dCurrency} maxlength="6" />
        </label>
      </div>
      <label class="field">
        <span class="k">Valid until (optional)</span>
        <input type="date" bind:value={dExpires} />
      </label>
      <label class="field">
        <span class="k">What it is good for</span>
        <textarea rows="2" bind:value={dDesc} maxlength="300" placeholder="One meal at the canteen or a partner restaurant"></textarea>
      </label>
      {#if actionError}<p class="error">{actionError}</p>{/if}
    </div>
    <svelte:fragment slot="actions">
      <button type="button" class="ghost" on:click={() => (declareOpen = false)}>Cancel</button>
      <button type="button" class="primary" on:click={submitDeclare} disabled={busy || !dUnit.trim()}>{busy ? "Declaring…" : "Declare"}</button>
    </svelte:fragment>
  </Sheet>
{/if}

{#if issueOpen}
  <Sheet title={`Issue ${issueOpen.name}`} on:close={() => (issueOpen = null)}>
    <div class="corp-sheet">
      <p class="sub">Issued vouchers belong to their holder at once; each issue is a signed entry an attester can dispute.</p>
      <label class="inline field">
        <input type="checkbox" bind:checked={iEveryone} style="min-height:auto" />
        <span class="k">Everyone in this organization ({members.length})</span>
      </label>
      {#if !iEveryone}
        <label class="field">
          <span class="k">To</span>
          <select bind:value={iTo}>
            <option value="">Choose…</option>
            {#each recipients as r (r.id)}<option value={r.id}>{r.label}</option>{/each}
          </select>
        </label>
      {/if}
      <label class="field">
        <span class="k">How many {iEveryone ? "each" : ""}</span>
        <input type="number" inputmode="decimal" min="0" step="any" bind:value={iAmount} />
      </label>
      <label class="field">
        <span class="k">Note</span>
        <input type="text" bind:value={iMemo} maxlength="120" placeholder="December lunches" />
      </label>
      {#if actionError}<p class="error">{actionError}</p>{/if}
    </div>
    <svelte:fragment slot="actions">
      <button type="button" class="ghost" on:click={() => (issueOpen = null)}>Cancel</button>
      <button type="button" class="primary" on:click={submitIssue} disabled={busy || !iAmount || (!iEveryone && !iTo)}>{busy ? "Issuing…" : "Issue"}</button>
    </svelte:fragment>
  </Sheet>
{/if}

{#if swapOpen}
  <Sheet title="Offer a swap" on:close={() => (swapOpen = false)}>
    <div class="corp-sheet">
      <p class="sub">Whoever takes it gives first; you then complete your side. Nothing leaves your balance until you do.</p>
      {#if iIssue}
        <label class="field">
          <span class="k">Offer as</span>
          <select bind:value={sAs} on:change={() => (sGive = "")}>
            <option value="me">Myself</option>
            <option value="org">This organization (its own vouchers)</option>
          </select>
        </label>
      {/if}
      <div class="grid2">
        <label class="field">
          <span class="k">I give</span>
          <select bind:value={sGive}>
            <option value="">Choose…</option>
            {#each giveChoices as c (key(c.def))}
              <option value={key(c.def)}>{c.def.name} ({c.def.unit}){c.balance != null ? ` — hold ${n(c.balance)}` : ""}</option>
            {/each}
          </select>
        </label>
        <label class="field">
          <span class="k">How many</span>
          <input type="number" inputmode="decimal" min="0" step="any" bind:value={sGiveAmount} />
        </label>
      </div>
      <div class="grid2">
        <label class="field">
          <span class="k">For</span>
          <select bind:value={sWant}>
            <option value="">Choose…</option>
            {#each allDefs.filter((d) => key(d) !== sGive) as d (key(d))}
              <option value={key(d)}>{d.name} ({d.unit}) · {issuerName(d.issuer)}</option>
            {/each}
          </select>
        </label>
        <label class="field">
          <span class="k">How many</span>
          <input type="number" inputmode="decimal" min="0" step="any" bind:value={sWantAmount} />
        </label>
      </div>
      <label class="field">
        <span class="k">Note</span>
        <input type="text" bind:value={sNote} maxlength="120" />
      </label>
      {#if actionError}<p class="error">{actionError}</p>{/if}
    </div>
    <svelte:fragment slot="actions">
      <button type="button" class="ghost" on:click={() => (swapOpen = false)}>Cancel</button>
      <button type="button" class="primary" on:click={submitSwap} disabled={busy || !sGive || !sWant || !sGiveAmount || !sWantAmount}>{busy ? "Posting…" : "Post swap"}</button>
    </svelte:fragment>
  </Sheet>
{/if}
