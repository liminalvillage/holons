<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  //
  // A holon's AI premium: whether its members can talk to the Holons
  // assistant in plain words (on Telegram, WhatsApp and Signal), and where to
  // subscribe — by card here (Stripe), or with Telegram Stars in the group.
  // The WhatsApp and Signal bots send groups to this page. What premium means
  // is @holons/core/premium; this page only shows it and opens the checkout.
  import { onMount } from "svelte";
  import { page } from "$app/stores";
  import { ID } from "../../../dashboard/store";
  import TitleBar from "../../../components/shared/TitleBar.svelte";
  import "../../../components/corporate/board.css";

  interface PremiumView {
    holon: string;
    required: boolean;
    known: boolean;
    active: boolean;
    until: number | null;
    source: string | null;
    recurring: boolean;
    card: boolean;
    telegramBot: string | null;
    price: string | null;
  }

  $: holonId = $page.params.id;
  $: if (holonId && holonId !== $ID) ID.set(holonId);
  $: paid = $page.url.searchParams.get("paid") === "1";

  let view: PremiumView | null = null;
  let error = "";
  let opening = false;

  async function load() {
    error = "";
    try {
      const res = await fetch(`/api/premium/${encodeURIComponent(holonId)}`);
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? `HTTP ${res.status}`);
      view = await res.json();
    } catch (e) {
      error = `Could not read this holon's premium: ${(e as Error).message}`;
    }
  }

  async function checkout() {
    opening = true;
    error = "";
    try {
      const res = await fetch("/api/premium/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ holon: holonId }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.url) throw new Error(body.error ?? `HTTP ${res.status}`);
      window.location.href = body.url;
    } catch (e) {
      error = (e as Error).message;
      opening = false;
    }
  }

  const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
  const SOURCE: Record<string, string> = {
    stars: "Telegram Stars",
    stripe: "card",
    comp: "the operator",
    grandfather: "the operator (early holon)",
  };

  onMount(() => {
    if (holonId) ID.set(holonId);
    void load();
    // Stripe's webhook lands a moment after the redirect: look again.
    if (paid) {
      const t = setTimeout(load, 4000);
      return () => clearTimeout(t);
    }
  });
</script>

<svelte:head>
  <title>AI premium</title>
</svelte:head>

<div class="corp-board">
  <TitleBar title="AI premium" />

  <p class="sub">
    With AI premium, members of this holon can mention the Holons bot — on Telegram, WhatsApp or Signal — and ask in plain
    words: "add a task to fix the gate", "what is on the shopping list?". Commands keep working without it.
  </p>

  {#if error}<p class="error" role="alert">{error}</p>{/if}

  {#if !view && !error}
    <p class="empty">Reading…</p>
  {:else if view}
    <div class="card">
      {#if !view.required}
        <p>AI premium is not required on this server: every holon can talk to the assistant.</p>
      {:else if view.active}
        <p class="big">Premium is on.</p>
        <p class="meta">
          {view.until ? `Until ${day(view.until)}` : "No end date"}{view.source ? ` · paid with ${SOURCE[view.source] ?? view.source}` : ""}{view.recurring ? " · renews monthly" : ""}
        </p>
      {:else}
        <p class="big">This holon does not have premium{paid ? " yet" : ""}.</p>
        {#if paid}<p class="meta">Thank you — your payment is being recorded. This page checks again in a moment.</p>{/if}
      {/if}
    </div>

    {#if view.required && (!view.active || view.until)}
      <div class="row-actions">
        {#if view.card}
          <button type="button" class="primary" on:click={checkout} disabled={opening}>
            {opening ? "Opening checkout…" : view.active ? "Extend by card" : "Subscribe by card"}
          </button>
        {/if}
        {#if view.telegramBot}
          <a class="button" href={`https://t.me/${view.telegramBot}?start=premium_${encodeURIComponent(holonId)}`} target="_blank" rel="noopener">
            Pay with Telegram Stars
          </a>
        {/if}
      </div>
      {#if view.price}<p class="note">{view.price}. Cancel any time; premium runs to the end of the paid month.</p>{/if}
      {#if !view.card && !view.telegramBot}
        <p class="empty">Payments are not set up on this server. Ask its operator to turn premium on for your holon.</p>
      {/if}
    {/if}
  {/if}
</div>

<style>
  .error {
    color: var(--danger, #b42318);
  }
  .button {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    padding: 0 1rem;
    border-radius: 0.5rem;
    border: 1px solid currentColor;
    text-decoration: none;
  }
  .primary {
    min-height: 44px;
  }
</style>
