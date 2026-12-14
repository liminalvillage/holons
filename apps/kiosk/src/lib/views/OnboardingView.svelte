<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // Onboarding into this holon, as the newcomer sees it: the holon's steps,
  // the one they are on, and its cards. Self cards are ticked right here
  // when the session key counts in the person's own holon; otherwise (a
  // Telegram holon the bot keeps) the card says to tick it in the bot chat.
  // A card someone from the holon vouches for only says so. A profile card
  // asks the fields the holon put on it. The bot moves them on (see
  // $lib/onboarding) — this view re-reads every few seconds while they
  // walk, so its moves show without a reload.
  //
  // It reads as the third page of joining, after the holon's front page and
  // the walk: the same reading face and paper, and the steps as a strand
  // (OnboardingSteps) whose hue where they stand tints the page.
  //
  // It is not a tab: while the key is not linked it IS the board (core's
  // joinGate, the layout's `joinPage`), and once linked the board opens.
  // Asking happens on the walk (`/apply`), never here: a person who has not
  // asked yet is pointed there, one who just asked is told it was sent, and
  // one whose request no longer carries the holon's DNA as it is now (an
  // admin changed it since) is asked to review it — nothing links until
  // they send it again.
  import { onDestroy } from "svelte";
  import { page } from "$app/stores";
  import { holonId, holonName, showNotice, standingRecheck } from "$lib/stores";
  import { isLoggedIn, loginOpen } from "$lib/auth";
  import { askedFor, type ReadiedRequest } from "$lib/hubmembers";
  import { hrefForPage } from "$lib/tabroute";
  import Icon from "$lib/components/Icon.svelte";
  import Identicon from "$lib/components/Identicon.svelte";
  import { sessionKeyPub } from "$lib/sessionKey";
  import {
    fieldLabel,
    loadMyOnboarding,
    myOnboarding,
    previewSteps,
    saveMyProfile,
    stepHue,
    tickCard,
    type MyOnboarding,
    type OnboardingCardView,
  } from "$lib/onboarding";
  import {
    DEFAULT_PROFILE_FIELDS,
    fieldAccepts,
    fieldText,
    fieldValue,
    onboardingRuns,
    type ProfileField,
  } from "@holons/core/onboarding";
  import { t } from "$lib/i18n";
  import OnboardingSteps from "$lib/components/OnboardingSteps.svelte";

  // The last read, kept in $lib/onboarding (one per holon on screen).
  let mine: MyOnboarding | null = null;
  $: mine = $myOnboarding?.holon === $holonId ? $myOnboarding.mine : null;
  let busy = false;
  /**
   * The key's own request, read from the relay (or, a moment after sending,
   * this screen's mark while it echoes): no bot has a record of it yet.
   */
  let asking: ReadiedRequest | null = null;
  /**
   * The holon declined that request (its own record, whoever wrote it: an
   * admin's screen or its bot). A new ask stands again.
   */
  let declined = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  /** What the person is typing, per profile field key. */
  let answers: Record<string, string> = {};
  /** Keys the person has typed into since the last read: kept as typed. */
  let touched = new Set<string>();

  async function load(holon: string | null) {
    if (!holon) return;
    try {
      const next = await loadMyOnboarding(holon);
      if (holon !== $holonId) return;
      myOnboarding.set({ holon, mine: next });
      const asked =
        next.state === "none" || next.state === "off"
          ? await askedFor(holon)
          : null;
      if (holon !== $holonId) return;
      asking = asked?.status === "pending" ? asked.request : null;
      declined = asked?.status === "declined";
      if (next.state === "walking") {
        const fill: Record<string, string> = {};
        for (const f of fieldsOf(next)) {
          if (touched.has(f.key)) continue;
          const stored = fieldText(f, next.profile?.[f.key]);
          fill[f.key] =
            stored || (f.key === "first_name" ? String(next.view.name) : "");
        }
        answers = { ...answers, ...fill };
      }
      // Linked: the board opens now, not at the next scheduled re-check.
      if (next.state === "linked") standingRecheck.update((n) => n + 1);
    } catch (err) {
      console.warn("[kiosk] onboarding read failed", err);
    }
  }

  /** Every field the holon's profile cards ask. */
  function fieldsOf(m: MyOnboarding): ProfileField[] {
    if (m.state !== "walking") return [];
    return m.view.steps.flatMap((s) =>
      s.cards.flatMap((c) =>
        c.confirm === "profile" ? (c.fields ?? DEFAULT_PROFILE_FIELDS) : [],
      ),
    );
  }

  // The session key lands a beat after the login: follow the key itself.
  $: (void load($holonId), $sessionKeyPub);

  // Re-read while something is moving: walking, or just asked.
  $: live = mine?.state === "walking" || !!asking;
  $: if (live && !timer) timer = setInterval(() => void load($holonId), 5000);
  $: if (!live && timer) {
    clearInterval(timer);
    timer = null;
  }
  onDestroy(() => timer && clearInterval(timer));

  $: holonLabel = $holonName || $holonId || "";

  // Where they stand on the strand: the page takes that step's hue.
  $: walk = $isLoggedIn && mine?.state === "walking" ? mine.view.steps : [];
  $: at = walk.findIndex((s) => s.state === "current");

  // What follows a request just sent: the holon's steps, where somebody
  // walks newcomers through them (core `onboardingRuns` — a holon with no
  // bot has nobody to deal them yet); otherwise only an admin's answer.
  $: askedSteps =
    mine &&
    (mine.state === "none" || mine.state === "off") &&
    onboardingRuns($holonId, mine.config)
      ? previewSteps($holonId ?? "", mine.config, -1)
      : [];

  $: applyHref = hrefForPage($page.url, "apply");
  // Their request does not carry the DNA as it is now: nothing links until
  // they walk the changed parts and send it again (core's mayLink).
  $: dnaBanner =
    mine?.state === "walking" &&
    mine.view.status === "pending" &&
    (mine.view.blocked === "dna" ||
      mine.view.dna === "outdated" ||
      mine.view.dna === "missing")
      ? mine.view.dna === "missing"
        ? "missing"
        : "changed"
      : asking?.readiness === "missing"
        ? "missing"
        : asking?.readiness === "outdated"
          ? "changed"
          : null;

  async function tick(card: OnboardingCardView) {
    if (mine?.state !== "walking" || busy) return;
    busy = true;
    try {
      await tickCard(mine.view, card);
      await load($holonId);
    } catch (err) {
      showNotice(
        $t("onb.tickFailed", {
          reason: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      busy = false;
    }
  }

  const cardFields = (card: OnboardingCardView): ProfileField[] =>
    card.fields ?? [...DEFAULT_PROFILE_FIELDS];

  /** Every required field answered, and every answer one its field takes. */
  const ready = (fields: ProfileField[], a: Record<string, string>) =>
    fields.every((f) =>
      (a[f.key] ?? "").trim() ? fieldAccepts(f, a[f.key]) : !f.required,
    );

  async function saveProfileForm(card: OnboardingCardView) {
    if (mine?.state !== "walking" || busy) return;
    busy = true;
    try {
      const fields = cardFields(card);
      await saveMyProfile(
        mine.view,
        fields,
        Object.fromEntries(
          fields
            .filter((f) => (answers[f.key] ?? "").trim())
            .map((f) => [f.key, fieldValue(f, answers[f.key])]),
        ),
      );
      for (const f of fields) touched.delete(f.key);
      showNotice($t("onb.profileSaved"));
      await load($holonId);
    } catch (err) {
      showNotice(
        $t("onb.tickFailed", {
          reason: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      busy = false;
    }
  }

  const INPUT: Record<string, string> = {
    text: "text",
    date: "date",
    url: "url",
    list: "text",
  };
  function typed(key: string, e: Event) {
    answers = {
      ...answers,
      [key]: (
        e.currentTarget as
          | HTMLInputElement
          | HTMLTextAreaElement
          | HTMLSelectElement
      ).value,
    };
    touched.add(key);
  }

  /** A multi field's picks, as the form holds them (values, comma-joined). */
  const picks = (key: string): string[] =>
    (answers[key] ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  function togglePick(key: string, value: string) {
    const now = picks(key);
    answers = {
      ...answers,
      [key]: (now.includes(value)
        ? now.filter((v) => v !== value)
        : [...now, value]
      ).join(", "),
    };
    touched.add(key);
  }
</script>

<div class="onboarding" style:--g={at >= 0 ? stepHue(at) : null}>
  <header class="hero">
    <p class="eyebrow">
      {#if $holonId}<Identicon class="mark" seed={$holonId} />{/if}
      <span>{$t("onb.eyebrow")}</span>
    </p>
    <h1 class="name">{holonLabel}</h1>
    {#if walk.length}
      <p class="lede">{$t("onb.intro", { holon: holonLabel })}</p>
      <div class="progress" aria-hidden="true">
        {#each walk as s, i (s.id)}
          <span class="seg {s.state}" style:--g={stepHue(i)}></span>
        {/each}
      </div>
      {#if at >= 0}
        <p class="meta">
          {$t("onb.progress", { n: at + 1, m: walk.length })}
        </p>
      {/if}
    {/if}
  </header>

  <div class="body">
    {#if dnaBanner && $isLoggedIn}
      <div class="notice" role="status">
        <span class="notice__ico" aria-hidden="true"
          ><Icon name="warning" /></span
        >
        <div class="notice__text">
          <p class="notice__title">
            {$t(dnaBanner === "missing" ? "onb.dnaMissing" : "front.blocked")}
          </p>
          <p>
            {$t(
              dnaBanner === "missing"
                ? "onb.dnaMissingHint"
                : "onb.dnaChangedHint",
              { holon: holonLabel },
            )}
          </p>
        </div>
        <a class="cta warn" href={applyHref}>{$t("onb.dnaReview")}</a>
      </div>
    {/if}
    {#if !$isLoggedIn || mine?.state === "nokey"}
      <section class="state">
        <span class="state__ico" aria-hidden="true"><Icon name="key" /></span>
        <p>{$t("onb.loginFirst")}</p>
        <button class="cta" type="button" on:click={() => loginOpen.set(true)}
          >{$t("onb.login")}</button
        >
      </section>
    {:else if !mine}
      <div class="skeleton" aria-busy="true" aria-label={$t("onb.loading")}>
        <span class="sk sk--a"></span>
        <span class="sk sk--b"></span>
        <span class="sk sk--b"></span>
      </div>
    {:else if mine.state === "linked"}
      <section class="state" role="status">
        <span class="state__ico lit" aria-hidden="true"
          ><Icon name="party" /></span
        >
        <p>{$t("onb.linked", { holon: holonLabel })}</p>
      </section>
    {:else if mine.state === "declined" || declined}
      <section class="state">
        <span class="state__ico" aria-hidden="true"><Icon name="block" /></span>
        <p>{$t("onb.declined", { holon: holonLabel })}</p>
        <a class="cta" href={applyHref}>{$t("onb.askAgain")}</a>
      </section>
    {:else if mine.state === "none" || mine.state === "off"}
      {#if asking && !dnaBanner}
        <section class="state" role="status">
          <span class="state__ico lit" aria-hidden="true"
            ><Icon name="send" /></span
          >
          <p>{$t(askedSteps.length ? "walk.sent" : "walk.sentNone")}</p>
        </section>
        {#if askedSteps.length}
          <OnboardingSteps steps={askedSteps} />
        {/if}
      {:else if !asking}
        <section class="state">
          <span class="state__ico" aria-hidden="true"><Icon name="dna" /></span>
          <p>{$t("onb.notAsked", { holon: holonLabel })}</p>
          <a class="cta" href={applyHref}>{$t("front.apply")}</a>
        </section>
      {/if}
    {:else}
      <OnboardingSteps steps={mine.view.steps} let:card>
        {#if card.confirm === "admin"}
          <p class="hint">
            <Icon name="hourglass" /><span>{$t("onb.ambassadorTicks")}</span>
          </p>
        {:else if card.confirm === "profile"}
          {#if mine.canTick}
            <form
              class="profile"
              on:submit|preventDefault={() => saveProfileForm(card)}
            >
              {#each cardFields(card) as f (f.key)}
                <label class:missing={card.missing?.includes(f.key)}>
                  <span class="q"
                    >{fieldLabel(f, $t)}{#if !f.required}{" "}<em
                        >{$t("onb.optional")}</em
                      >{/if}</span
                  >
                  {#if f.type === "longtext"}
                    <textarea
                      rows="3"
                      value={answers[f.key] ?? ""}
                      on:input={(e) => typed(f.key, e)}
                    ></textarea>
                  {:else if f.type === "choice"}
                    <select
                      value={answers[f.key] ?? ""}
                      on:change={(e) => typed(f.key, e)}
                    >
                      <option value=""></option>
                      {#each f.options ?? [] as o (o.value)}
                        <option value={o.value}>{o.label}</option>
                      {/each}
                    </select>
                  {:else if f.type === "multi"}
                    <span class="picks" role="group">
                      {#each f.options ?? [] as o (o.value)}
                        <label class="pick">
                          <input
                            type="checkbox"
                            checked={picks(f.key).includes(o.value)}
                            on:change={() => togglePick(f.key, o.value)}
                          />
                          <span>{o.label}</span>
                        </label>
                      {/each}
                    </span>
                  {:else}
                    <input
                      type={INPUT[f.type]}
                      value={answers[f.key] ?? ""}
                      placeholder={f.type === "list"
                        ? $t("onb.listHint")
                        : f.type === "url"
                          ? "https://"
                          : ""}
                      autocomplete={f.key === "first_name"
                        ? "given-name"
                        : f.key === "last_name"
                          ? "family-name"
                          : "off"}
                      on:input={(e) => typed(f.key, e)}
                    />
                  {/if}
                </label>
              {/each}
              <button
                class="cta"
                type="submit"
                disabled={busy || !ready(cardFields(card), answers)}
                >{$t("onb.profileSave")}</button
              >
            </form>
          {:else}
            <p class="hint">
              <Icon name="chat" /><span>{$t("onb.profileInTelegram")}</span>
            </p>
          {/if}
        {:else if mine.canTick}
          <button
            class="cta"
            type="button"
            disabled={busy}
            on:click={() => tick(card)}
            ><Icon name="check" />{$t("onb.tick")}</button
          >
        {:else}
          <p class="hint">
            <Icon name="chat" /><span>{$t("onb.tickInTelegram")}</span>
          </p>
        {/if}
      </OnboardingSteps>
    {/if}
  </div>
</div>

<style>
  .onboarding {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    background: var(--card);
  }

  /* ── Hero: whose onboarding this is, and how far along ── */
  .hero {
    text-align: center;
    padding: clamp(2.4rem, 6vw, 4.6rem) clamp(1rem, 4vw, 3rem)
      clamp(1.6rem, 3vw, 2.4rem);
    background:
      radial-gradient(
        120% 90% at 50% 0%,
        color-mix(in srgb, var(--g, var(--teal)) 14%, transparent),
        transparent 70%
      ),
      var(--card);
  }
  .eyebrow {
    margin: 0;
    display: inline-flex;
    align-items: center;
    gap: 0.6rem;
    font-size: 0.76rem;
    font-weight: 700;
    letter-spacing: 0.3em;
    text-transform: uppercase;
    color: color-mix(in srgb, var(--g, var(--teal)) 30%, var(--ink-soft));
  }
  .eyebrow :global(.mark) {
    font-size: 1.6rem;
    color: var(--teal-ink);
  }
  .name {
    margin: 0.8rem auto 0;
    max-width: 20ch;
    font-family: var(--font-serif);
    font-weight: 400;
    font-size: clamp(2.2rem, 1.5rem + 3vw, 3.8rem);
    line-height: 1.05;
    letter-spacing: 0.01em;
    color: var(--ink);
    overflow-wrap: anywhere;
    text-wrap: balance;
  }
  .lede {
    margin: 1.1rem auto 0;
    max-width: 34rem;
    font-family: var(--font-serif);
    font-size: clamp(1.08rem, 1rem + 0.35vw, 1.25rem);
    line-height: 1.55;
    color: var(--ink-soft);
    text-wrap: pretty;
  }
  /* The strand at a glance: one segment per step, in its hue once walked. */
  .progress {
    margin: 1.5rem auto 0;
    max-width: 22rem;
    display: flex;
    gap: 4px;
  }
  .seg {
    flex: 1;
    height: 6px;
    border-radius: 6px;
    background: var(--line);
  }
  .seg.done,
  .seg.current {
    background: var(--g, var(--teal));
  }
  .seg.current {
    box-shadow:
      0 0 0 2px var(--card),
      0 0 0 3.5px var(--ink-soft);
  }
  .meta {
    margin: 0.75rem 0 0;
    font-size: 0.74rem;
    font-weight: 700;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--ink-soft);
    font-variant-numeric: tabular-nums;
  }

  .body {
    max-width: 46rem;
    margin: 0 auto;
    padding: 0.6rem clamp(1rem, 4vw, 2rem) 3rem;
    box-sizing: border-box;
    animation: kiosk-fade 0.35s ease both;
  }

  /* ── One thing to say, one thing to do ── */
  .state {
    margin: 0 auto;
    max-width: 30rem;
    padding: 0.8rem 0 2rem;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.9rem;
    text-align: center;
  }
  .state p {
    margin: 0;
    font-family: var(--font-serif);
    font-size: 1.3rem;
    line-height: 1.4;
    color: var(--ink);
    text-wrap: balance;
  }
  .state__ico {
    width: 3.2rem;
    height: 3.2rem;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 1.4rem;
    background: var(--paper);
    color: var(--ink-soft);
  }
  .state__ico.lit {
    background: var(--teal-wash);
    color: var(--teal-ink);
  }

  .cta {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    min-height: 48px;
    box-sizing: border-box;
    padding: 0 1.4rem;
    border-radius: 999px;
    background: var(--teal);
    color: var(--on-teal);
    font: inherit;
    font-weight: 700;
    text-decoration: none;
    box-shadow: var(--shadow-soft);
    transition:
      background 0.2s ease,
      transform 0.2s ease,
      opacity 0.2s ease;
  }
  .cta:hover:not(:disabled) {
    background: var(--teal-deep);
  }
  .cta:active:not(:disabled) {
    transform: scale(0.98);
  }
  .cta:focus-visible {
    outline: 2px solid var(--teal-ink);
    outline-offset: 2px;
  }
  .cta:disabled {
    opacity: 0.45;
    box-shadow: none;
    cursor: not-allowed;
  }
  .cta.warn {
    background: var(--caution);
    color: var(--card);
  }
  .cta.warn:hover {
    background: color-mix(in srgb, var(--caution) 86%, var(--ink));
  }

  /* ── What a card says while it waits on someone else ── */
  .hint {
    margin: 0;
    display: flex;
    align-items: flex-start;
    gap: 0.55rem;
    padding: 0.65rem 0.85rem;
    border-radius: 12px;
    background: var(--paper);
    color: var(--ink-soft);
    font-size: 0.9rem;
    line-height: 1.45;
  }
  .hint :global(.icon) {
    margin-top: 0.2em;
  }

  /* ── The profile a card asks for ── */
  .profile {
    align-self: stretch;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.9rem;
  }
  .profile label {
    align-self: stretch;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    font-size: 0.88rem;
    color: var(--ink-soft);
  }
  .profile label em {
    font-style: normal;
    opacity: 0.8;
  }
  .profile label.missing .q {
    color: var(--ink);
    font-weight: 600;
  }
  .profile input:not([type="checkbox"]),
  .profile textarea,
  .profile select {
    font: inherit;
    font-size: 1rem;
    width: 100%;
    min-height: 48px;
    box-sizing: border-box;
    padding: 0 0.9rem;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--paper);
    color: var(--ink);
    transition: border-color 0.2s ease;
  }
  .profile textarea {
    padding: 0.7rem 0.9rem;
    min-height: 6rem;
    line-height: 1.5;
    resize: vertical;
  }
  .profile input:not([type="checkbox"]):focus-visible,
  .profile textarea:focus-visible,
  .profile select:focus-visible {
    outline: 2px solid var(--teal-ink);
    outline-offset: 1px;
    border-color: transparent;
  }
  .picks {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
  }
  .profile label.pick {
    align-self: auto;
    flex-direction: row;
    align-items: center;
    gap: 0.5rem;
    min-height: 44px;
    padding: 0 0.95rem 0 0.8rem;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--card);
    color: var(--ink);
    cursor: pointer;
    transition:
      border-color 0.2s ease,
      background 0.2s ease;
  }
  .profile label.pick:has(input:checked) {
    border-color: color-mix(in srgb, var(--teal) 45%, var(--line));
    background: var(--teal-wash);
  }
  .profile label.pick:has(input:focus-visible) {
    outline: 2px solid var(--teal-ink);
    outline-offset: 2px;
  }
  .profile label.pick input {
    flex: 0 0 auto;
    width: 1.15rem;
    height: 1.15rem;
    margin: 0;
    accent-color: var(--teal);
    cursor: pointer;
  }

  /* ── Their request no longer carries the DNA as it is ── */
  .notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.7rem 1rem;
    margin: 0 0 1.6rem;
    padding: 1rem 1.1rem;
    border-radius: 16px;
    background: color-mix(in srgb, var(--caution) 12%, var(--card));
    border: 1px solid color-mix(in srgb, var(--caution) 35%, var(--line));
  }
  .notice__ico {
    flex: 0 0 auto;
    width: 2.6rem;
    height: 2.6rem;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 1.2rem;
    background: color-mix(in srgb, var(--caution) 16%, var(--card));
    color: var(--caution);
  }
  .notice__text {
    flex: 1 1 14rem;
    min-width: 0;
  }
  .notice__text p {
    margin: 0;
    font-size: 0.92rem;
    line-height: 1.45;
    color: var(--ink-soft);
  }
  .notice__text .notice__title {
    margin-bottom: 0.15rem;
    font-family: var(--font-serif);
    font-size: 1.15rem;
    color: var(--ink);
  }

  /* ── Loading ── */
  .skeleton {
    display: flex;
    flex-direction: column;
    gap: 0.9rem;
    padding-top: 0.6rem;
  }
  .sk {
    display: block;
    border-radius: 16px;
    background: var(--paper);
    animation: sk-pulse 1.6s ease-in-out infinite;
  }
  .sk--a {
    width: min(14rem, 60%);
    height: 1.6rem;
    border-radius: 10px;
  }
  .sk--b {
    height: 5.5rem;
  }
  @keyframes sk-pulse {
    50% {
      opacity: 0.55;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .body,
    .sk {
      animation: none;
    }
    .cta,
    .profile input,
    .profile textarea,
    .profile select,
    .profile label.pick {
      transition: none;
    }
  }
</style>
