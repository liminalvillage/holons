<script lang="ts">
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // Shared purchases — pool orders so everyone pays the cheaper tier.
  //
  //   OPEN     purchases taking pledges: the tier ladder, today's price, the
  //            saving, how many more units reach the next break; pledge or
  //            change your quantity in place.
  //   PAST     closed, ordered, delivered or cancelled purchases, with what
  //            each pledger owes.
  //
  // Meaning lives in `@holons/core/purchases` (tiers, pooling, the close that
  // writes one expense per pledger). This board only arranges it.
  import { getContext, onDestroy } from "svelte";
  import type { HoloSphere } from "holosphere";
  import { ID } from "../../dashboard/store";
  import { telegramUser } from "$lib/stores/telegram";
  import { nostrPublicKey } from "$lib/stores/nostr";
  import { nameMap as knownNames, resolvedName, resolveNames } from "$lib/stores/nameResolver";
  import {
    closePurchase,
    createPurchase,
    livePledges,
    normalizeTiers,
    pledgeToPurchase,
    readPurchases,
    setPurchaseStatus,
    settlementLines,
    summarizePurchase,
    PurchaseError,
    type Purchase,
    type PurchaseSummary,
    type PurchaseWithPledges,
  } from "@holons/core/purchases";
  import PillSwitch from "../flows/PillSwitch.svelte";
  import TitleBar from "../shared/TitleBar.svelte";
  import Sheet from "../flows/Sheet.svelte";
  import "./board.css";

  const holosphere = getContext("holosphere") as HoloSphere;

  type Panel = "open" | "past";
  const PANELS = [
    { id: "open", label: "Open", glyph: "🛒" },
    { id: "past", label: "Past", glyph: "✓" },
  ];
  let panel: Panel = "open";

  $: selfId = $telegramUser ? String($telegramUser.id) : ($nostrPublicKey ?? null);
  $: selfName = $telegramUser
    ? [$telegramUser.first_name, $telegramUser.last_name].filter(Boolean).join(" ") || $telegramUser.username
    : undefined;

  // ── Data ────────────────────────────────────────────────────────────────
  let holonID = "";
  let loading = true;
  let rows: PurchaseWithPledges[] = [];
  let error = "";
  let now = Date.now();
  let seq = 0;

  async function load(id: string) {
    const mine = ++seq;
    try {
      const got = await readPurchases(holosphere as never, id);
      if (mine !== seq || id !== holonID) return;
      rows = got;
      now = Date.now();
      resolveNames([...new Set(got.flatMap((r) => [r.purchase.organizer.id, ...r.pledges.map((p) => p.party)]))]);
    } catch (err) {
      if (mine === seq) error = err instanceof Error ? err.message : String(err);
    } finally {
      if (mine === seq) loading = false;
    }
  }

  function bind(id: string) {
    holonID = id;
    rows = [];
    loading = true;
    error = "";
    void load(id);
  }
  $: if ($ID && $ID !== holonID) bind($ID);

  // Pledges come from everyone; re-read now and then so the ladder moves.
  const timer = setInterval(() => holonID && void load(holonID), 30_000);
  onDestroy(() => clearInterval(timer));

  type Row = PurchaseWithPledges & { summary: PurchaseSummary; mine: number };
  $: enriched = rows.map((r) => ({
    ...r,
    summary: summarizePurchase(r.purchase, r.pledges, now),
    mine: livePledges(r.pledges, r.purchase.id).find((p) => p.party === selfId)?.qty ?? 0,
  })) as Row[];
  $: openRows = enriched.filter((r) => r.purchase.status === "open");
  $: pastRows = enriched.filter((r) => r.purchase.status !== "open");
  $: totalSaved = enriched
    .filter((r) => r.purchase.status !== "cancelled" && r.purchase.status !== "open")
    .reduce((s, r) => s + r.summary.savings, 0);

  const nameOf = (id: string) => resolvedName(id, $knownNames);

  const money = (v: number | null | undefined, currency: string) =>
    v == null ? "—" : `${v.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${currency.toUpperCase()}`;
  const qty = (v: number, unit: string) => `${v.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${unit}`;

  function deadlineText(p: Purchase): string {
    if (!p.deadline) return "No deadline";
    const t = Date.parse(p.deadline);
    const d = new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    return t <= now ? `Closed for pledges ${d}` : `Pledges until ${d}`;
  }

  const PHASE: Record<string, { label: string; tone: string }> = {
    "below-minimum": { label: "Below minimum order", tone: "warn" },
    pooling: { label: "Pooling", tone: "" },
    "deadline-passed": { label: "Deadline passed", tone: "warn" },
    closed: { label: "Closed — to order", tone: "" },
    ordered: { label: "Ordered", tone: "" },
    delivered: { label: "Delivered", tone: "muted" },
    cancelled: { label: "Cancelled", tone: "bad" },
  };

  /** Ladder geometry: the axis runs a bit past the top tier or the pooled total. */
  function ladder(r: Row) {
    const tiers = normalizeTiers(r.purchase.tiers);
    const max = Math.max(r.summary.totalQty, ...(tiers.map((t) => t.minQty) as number[])) * 1.15 || 1;
    return {
      fill: Math.min(100, (r.summary.totalQty / max) * 100),
      marks: tiers.map((t) => ({ ...t, at: (t.minQty / max) * 100, hit: r.summary.tier?.minQty === t.minQty })),
    };
  }

  // ── Actions ─────────────────────────────────────────────────────────────
  let busy = "";
  let actionError: Record<string, string> = {};
  let drafts: Record<string, string> = {};

  function fail(id: string, err: unknown) {
    actionError = { ...actionError, [id]: err instanceof PurchaseError || err instanceof Error ? err.message : String(err) };
  }

  async function pledge(r: Row) {
    if (!selfId || busy) return;
    const raw = drafts[r.purchase.id] ?? String(r.mine || "");
    const n = Number(String(raw).replace(",", "."));
    if (!Number.isFinite(n) || n < 0) return fail(r.purchase.id, new Error("Enter a quantity."));
    busy = r.purchase.id;
    actionError = { ...actionError, [r.purchase.id]: "" };
    try {
      await pledgeToPurchase(holosphere as never, holonID, {
        purchaseId: r.purchase.id,
        party: { id: selfId, ...(selfName ? { name: selfName } : {}) },
        qty: n,
      });
      drafts = { ...drafts, [r.purchase.id]: "" };
      await load(holonID);
    } catch (err) {
      fail(r.purchase.id, err);
    } finally {
      busy = "";
    }
  }

  async function close(r: Row) {
    if (!selfId || busy) return;
    const s = r.summary;
    const ok = confirm(
      `Close "${r.purchase.title}" at ${qty(s.totalQty, r.purchase.unit)} × ${money(s.unitPrice, r.purchase.currency)}?\n\n` +
        `Each pledger's share becomes an expense you fronted, so balances show who owes you what.`,
    );
    if (!ok) return;
    busy = r.purchase.id;
    try {
      await closePurchase(holosphere as never, holonID, { purchaseId: r.purchase.id, by: selfId });
      await load(holonID);
    } catch (err) {
      fail(r.purchase.id, err);
    } finally {
      busy = "";
    }
  }

  async function move(r: Row, status: "ordered" | "delivered" | "cancelled") {
    if (!selfId || busy) return;
    if (status === "cancelled" && !confirm(`Cancel "${r.purchase.title}"?`)) return;
    busy = r.purchase.id;
    try {
      await setPurchaseStatus(holosphere as never, holonID, { purchaseId: r.purchase.id, status, by: selfId });
      await load(holonID);
    } catch (err) {
      fail(r.purchase.id, err);
    } finally {
      busy = "";
    }
  }

  // ── New purchase sheet ──────────────────────────────────────────────────
  let formOpen = false;
  let fItem = "";
  let fTitle = "";
  let fSupplier = "";
  let fUnit = "";
  let fCurrency = "EUR";
  let fDeadline = "";
  let fNote = "";
  let fTiers: { minQty: string; unitPrice: string }[] = [];
  let formError = "";
  let saving = false;

  function openForm() {
    fItem = fTitle = fSupplier = fNote = fDeadline = "";
    fUnit = "";
    fCurrency = "EUR";
    fTiers = [
      { minQty: "", unitPrice: "" },
      { minQty: "", unitPrice: "" },
    ];
    formError = "";
    formOpen = true;
  }

  async function save() {
    if (!selfId || saving) return;
    saving = true;
    formError = "";
    try {
      const p = await createPurchase(holosphere as never, holonID, {
        item: fItem,
        title: fTitle,
        supplier: fSupplier,
        unit: fUnit,
        currency: fCurrency,
        tiers: fTiers.map((t) => ({ minQty: Number(String(t.minQty).replace(",", ".")), unitPrice: Number(String(t.unitPrice).replace(",", ".")) })),
        deadline: fDeadline || null,
        note: fNote,
        organizer: { id: selfId, ...(selfName ? { name: selfName } : {}) },
      });
      formOpen = false;
      panel = "open";
      await load(holonID);
      drafts = { ...drafts, [p.id]: "" };
    } catch (err) {
      formError = err instanceof Error ? err.message : String(err);
    } finally {
      saving = false;
    }
  }
</script>

<div class="corp-board">
  <TitleBar title="Shared Purchases">
    <button slot="actions" type="button" class="primary" on:click={openForm} disabled={!selfId} title={selfId ? "" : "Sign in to open a purchase"}>
      + New purchase
    </button>
  </TitleBar>

  {#if totalSaved > 0}
    <p class="sub">Saved by pooling so far: <strong class="num">{totalSaved.toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong> (against ordering alone).</p>
  {/if}

  <nav class="tabs">
    <PillSwitch options={PANELS} value={panel} onChange={(id) => (panel = id as Panel)} label="Which purchases" stretch />
  </nav>

  {#if error}<p class="error">{error}</p>{/if}

  {#if loading && !rows.length}
    <p class="empty">Reading purchases…</p>
  {:else if panel === "open"}
    {#if !openRows.length}
      <p class="empty">No purchase is pooling right now. Open one: name the item and the supplier's price breaks.</p>
    {:else}
      <ul class="cards">
        {#each openRows as r (r.purchase.id)}
          {@const p = r.purchase}
          {@const s = r.summary}
          {@const l = ladder(r)}
          <li class="card">
            <div class="card-head">
              <div>
                <h3>{p.title}</h3>
                <div class="meta">
                  {#if p.title !== p.item}<span>{p.item}</span>{/if}
                  {#if p.supplier}<span>from {p.supplier}</span>{/if}
                  <span>by {nameOf(p.organizer.id)}</span>
                  <span>{deadlineText(p)}</span>
                </div>
              </div>
              <span class="chip {PHASE[s.phase]?.tone ?? ''}">{PHASE[s.phase]?.label ?? s.phase}</span>
            </div>

            <p class="ladder-legend">Price breaks: order this much (above), everyone pays this each (below)</p>
            <div class="ladder" role="img" aria-label="Pooled {qty(s.totalQty, p.unit)} against the price tiers">
              <div class="fill" style="width:{l.fill}%"></div>
              {#each l.marks as m (m.minQty)}
                <div class="mark" class:hit={m.hit} style="left:{m.at}%">
                  <span class="q">{qty(m.minQty, p.unit)}</span>
                  <span class="p">{money(m.unitPrice, p.currency)}</span>
                </div>
              {/each}
            </div>

            <div class="stats">
              <div class="stat"><span class="k">Pooled</span><span class="num">{qty(s.totalQty, p.unit)}</span></div>
              <div class="stat"><span class="k">Price now</span><span class="num">{s.unitPrice == null ? "Not yet" : `${money(s.unitPrice, p.currency)}/${p.unit}`}</span></div>
              <div class="stat"><span class="k">Saving</span><span class="num">{s.savingsPct}% · {money(s.savings, p.currency)}</span></div>
              <div class="stat"><span class="k">Pledgers</span><span class="num">{s.pledgers}</span></div>
            </div>
            {#if s.next}
              <p class="note">
                <strong>{qty(s.next.missing, p.unit)}</strong> more and everyone pays
                <strong>{money(s.next.tier.unitPrice, p.currency)}/{p.unit}</strong>.
              </p>
            {/if}
            {#if p.note}<p class="note">{p.note}</p>{/if}

            <div class="row-actions">
              {#if selfId && s.phase !== "deadline-passed"}
                <label class="inline">
                  <span class="sub">My pledge</span>
                  <input
                    class="qty"
                    type="number"
                    inputmode="decimal"
                    min="0"
                    step="any"
                    placeholder={String(r.mine || 0)}
                    bind:value={drafts[p.id]}
                    aria-label="Quantity to pledge, in {p.unit}"
                  />
                  <span class="sub">{p.unit}</span>
                </label>
                <button type="button" class="primary" disabled={busy === p.id} on:click={() => pledge(r)}>
                  {r.mine ? "Update pledge" : "Pledge"}
                </button>
                {#if r.mine}
                  <button type="button" class="ghost" disabled={busy === p.id} on:click={() => { drafts = { ...drafts, [p.id]: "0" }; pledge(r); }}>
                    Withdraw
                  </button>
                {/if}
              {/if}
            </div>
            {#if selfId === p.organizer.id}
              <!-- The organizer's own controls, apart from everyone's pledge row. -->
              <div class="row-actions owner-actions">
                <span class="sub">You organize this purchase</span>
                <span class="spacer"></span>
                <button type="button" class="ghost" disabled={busy === p.id || !s.minimumReached} on:click={() => close(r)} title={s.minimumReached ? "" : "The pledges do not reach the minimum order yet"}>
                  Close & split costs
                </button>
                <button type="button" class="danger" disabled={busy === p.id} on:click={() => move(r, "cancelled")}>Cancel purchase</button>
              </div>
            {/if}
            {#if actionError[p.id]}<p class="error">{actionError[p.id]}</p>{/if}

            {#if r.pledges.length}
              <details>
                <summary class="note">Who pledged</summary>
                <table>
                  <tbody>
                    {#each livePledges(r.pledges, p.id) as pl (pl.party)}
                      <tr><td>{pl.name || nameOf(pl.party)}</td><td class="r">{qty(pl.qty, p.unit)}</td></tr>
                    {/each}
                  </tbody>
                </table>
              </details>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  {:else if !pastRows.length}
    <p class="empty">Nothing closed yet.</p>
  {:else}
    <ul class="cards">
      {#each pastRows as r (r.purchase.id)}
        {@const p = r.purchase}
        {@const s = r.summary}
        <li class="card">
          <div class="card-head">
            <div>
              <h3>{p.title}</h3>
              <div class="meta">
                {#if p.supplier}<span>from {p.supplier}</span>{/if}
                <span>by {nameOf(p.organizer.id)}</span>
                {#if p.closedAt}<span>closed {new Date(p.closedAt).toLocaleDateString()}</span>{/if}
              </div>
            </div>
            <span class="chip {PHASE[s.phase]?.tone ?? ''}">{PHASE[s.phase]?.label ?? s.phase}</span>
          </div>
          {#if p.status !== "cancelled" && s.unitPrice != null}
            <div class="stats">
              <div class="stat"><span class="k">Quantity</span><span class="num">{qty(s.totalQty, p.unit)}</span></div>
              <div class="stat"><span class="k">At</span><span class="num">{money(s.unitPrice, p.currency)}/{p.unit}</span></div>
              <div class="stat"><span class="k">Total</span><span class="num">{money(Math.round(s.totalQty * s.unitPrice * 100) / 100, p.currency)}</span></div>
              <div class="stat"><span class="k">Saved</span><span class="num">{money(s.savings, p.currency)}</span></div>
            </div>
            <table>
              <thead><tr><th>Who</th><th class="r">Qty</th><th class="r">Owes {nameOf(p.organizer.id)}</th></tr></thead>
              <tbody>
                {#each settlementLines(r.pledges, s.unitPrice, p.id) as line (line.party)}
                  <tr>
                    <td>{line.name || nameOf(line.party)}</td>
                    <td class="r">{qty(line.qty, p.unit)}</td>
                    <td class="r">{line.party === p.organizer.id ? "— (organizer)" : money(line.cost, p.currency)}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
            <p class="note">Recorded as expenses — see <a href={`/${holonID}/expenses`}>Expenses</a> for balances.</p>
          {/if}
          {#if selfId === p.organizer.id && (p.status === "closed" || p.status === "ordered")}
            <div class="row-actions">
              {#if p.status === "closed"}
                <button type="button" class="primary" disabled={busy === p.id} on:click={() => move(r, "ordered")}>Mark ordered</button>
                <button type="button" class="danger" disabled={busy === p.id} on:click={() => move(r, "cancelled")}>Cancel</button>
              {:else}
                <button type="button" class="primary" disabled={busy === p.id} on:click={() => move(r, "delivered")}>Mark delivered</button>
              {/if}
            </div>
          {/if}
          {#if actionError[p.id]}<p class="error">{actionError[p.id]}</p>{/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>

{#if formOpen}
  <Sheet title="New shared purchase" on:close={() => (formOpen = false)}>
    <div class="corp-sheet">
      <p class="sub">Put in the supplier's price breaks; pledges add up, and the total picks one price for everyone.</p>
      <label class="field">
        <span class="k">What are you buying?</span>
        <!-- svelte-ignore a11y_autofocus -->
        <input type="text" bind:value={fItem} maxlength="80" placeholder="Coffee beans, 1 kg bags" autofocus />
      </label>
      <div class="grid2">
        <label class="field">
          <span class="k">Title (optional)</span>
          <input type="text" bind:value={fTitle} maxlength="80" placeholder="Q1 office coffee" />
        </label>
        <label class="field">
          <span class="k">Supplier</span>
          <input type="text" bind:value={fSupplier} maxlength="80" placeholder="Roastery Rossi" />
        </label>
      </div>
      <div class="grid2">
        <label class="field">
          <span class="k">Counted in</span>
          <input type="text" bind:value={fUnit} maxlength="20" placeholder="kg, box, licence" />
        </label>
        <label class="field">
          <span class="k">Currency</span>
          <input type="text" bind:value={fCurrency} maxlength="6" />
        </label>
      </div>
      <div class="field">
        <span class="k">Price tiers — from this many units, this price each</span>
        {#each fTiers as t, i (i)}
          <div class="tier-row">
            <input type="number" inputmode="decimal" min="0" step="any" bind:value={t.minQty} placeholder={i === 0 ? "Minimum order" : "From qty"} aria-label="From quantity" />
            <input type="number" inputmode="decimal" min="0" step="any" bind:value={t.unitPrice} placeholder="Unit price" aria-label="Unit price" />
            <button type="button" class="ghost" aria-label="Remove tier" on:click={() => (fTiers = fTiers.filter((_, j) => j !== i))} disabled={fTiers.length < 2}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
          </div>
        {/each}
        <button type="button" class="ghost" on:click={() => (fTiers = [...fTiers, { minQty: "", unitPrice: "" }])}>+ Add tier</button>
      </div>
      <label class="field">
        <span class="k">Pledges close (optional)</span>
        <input type="datetime-local" bind:value={fDeadline} />
      </label>
      <label class="field">
        <span class="k">Note</span>
        <textarea rows="2" bind:value={fNote} maxlength="400" placeholder="Delivery to the office, Thursday"></textarea>
      </label>
      {#if formError}<p class="error">{formError}</p>{/if}
    </div>
    <svelte:fragment slot="actions">
      <button type="button" class="ghost" on:click={() => (formOpen = false)}>Cancel</button>
      <button type="button" class="primary" on:click={save} disabled={saving || !fItem.trim()}>{saving ? "Opening…" : "Open purchase"}</button>
    </svelte:fragment>
  </Sheet>
{/if}
