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
  import { sessionKeyPub } from "$lib/sessionKey";
  import {
    fieldLabel,
    loadMyOnboarding,
    myOnboarding,
    previewSteps,
    saveMyProfile,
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

<div class="onboarding">
  <div class="head">
    <h2>{$t("onb.title", { holon: holonLabel })}</h2>
  </div>
  <div class="scrollarea">
    {#if dnaBanner && $isLoggedIn}
      <div class="banner" role="status">
        <span class="banner__ico" aria-hidden="true"
          ><Icon name="warning" /></span
        >
        <div class="banner__text">
          <p class="banner__title">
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
        <a class="cta" href={applyHref}>{$t("onb.dnaReview")}</a>
      </div>
    {/if}
    {#if !$isLoggedIn || mine?.state === "nokey"}
      <p class="state">
        {$t("onb.loginFirst")}
        <br /><button
          class="cta"
          type="button"
          on:click={() => loginOpen.set(true)}>{$t("onb.login")}</button
        >
      </p>
    {:else if !mine}
      <p class="state">{$t("onb.loading")}</p>
    {:else if mine.state === "linked"}
      <p class="state">{$t("onb.linked", { holon: holonLabel })}</p>
    {:else if mine.state === "declined" || declined}
      <p class="state">
        {$t("onb.declined", { holon: holonLabel })}
        <br /><a class="cta" href={applyHref}>{$t("onb.askAgain")}</a>
      </p>
    {:else if mine.state === "none" || mine.state === "off"}
      {#if asking && !dnaBanner}
        <div class="sent" role="status">
          <span class="sent__ico" aria-hidden="true"><Icon name="send" /></span>
          <p>{$t(askedSteps.length ? "walk.sent" : "walk.sentNone")}</p>
        </div>
        {#if askedSteps.length}
          <OnboardingSteps steps={askedSteps} />
        {/if}
      {:else if !asking}
        <p class="state">
          {$t("onb.notAsked", { holon: holonLabel })}
          <br /><a class="cta" href={applyHref}>{$t("front.apply")}</a>
        </p>
      {/if}
    {:else}
      <p class="intro">{$t("onb.intro", { holon: holonLabel })}</p>
      <OnboardingSteps steps={mine.view.steps} let:card>
        {#if card.confirm === "admin"}
          <p class="hint">{$t("onb.ambassadorTicks")}</p>
        {:else if card.confirm === "profile"}
          {#if mine.canTick}
            <form
              class="profile"
              on:submit|preventDefault={() => saveProfileForm(card)}
            >
              {#each cardFields(card) as f (f.key)}
                <label class:missing={card.missing?.includes(f.key)}>
                  <span
                    >{fieldLabel(f, $t)}{#if !f.required}
                      <em>{$t("onb.optional")}</em>{/if}</span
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
            <p class="hint">{$t("onb.profileInTelegram")}</p>
          {/if}
        {:else if mine.canTick}
          <button
            class="cta"
            type="button"
            disabled={busy}
            on:click={() => tick(card)}>{$t("onb.tick")}</button
          >
        {:else}
          <p class="hint">{$t("onb.tickInTelegram")}</p>
        {/if}
      </OnboardingSteps>
    {/if}
  </div>
</div>

<style>
  .onboarding {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .head {
    flex: 0 0 auto;
    padding: 0.8rem 1.4rem 0.6rem;
    text-align: center;
  }
  .head h2 {
    margin: 0;
    font-size: 1.45rem;
    font-weight: 700;
    color: var(--ink);
  }
  .scrollarea {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0.2rem 1.4rem 1.2rem;
    max-width: 44rem;
    width: 100%;
    margin: 0 auto;
    box-sizing: border-box;
  }
  .state,
  .intro {
    text-align: center;
    color: var(--ink-soft);
    line-height: 1.5;
  }
  .hint {
    margin: 0;
    font-size: 0.9rem;
    color: var(--ink-soft);
  }
  .profile {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .profile label em {
    font-style: normal;
    opacity: 0.75;
  }
  .profile label.missing span {
    color: var(--ink);
    font-weight: 600;
  }
  .profile label {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    font-size: 0.9rem;
    color: var(--ink-soft);
  }
  .profile input,
  .profile textarea,
  .profile select {
    font: inherit;
    padding: 0.55rem 0.7rem;
    border-radius: 10px;
    border: 1px solid var(--ghost);
    background: var(--paper);
    color: var(--ink);
  }
  .profile select {
    min-height: 44px;
  }
  .picks {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }
  .profile label.pick {
    flex-direction: row;
    align-items: center;
    gap: 0.45rem;
    min-height: 44px;
    padding: 0 0.75rem;
    border-radius: 999px;
    border: 1px solid var(--ghost);
    color: var(--ink);
    cursor: pointer;
  }
  .profile label.pick input {
    padding: 0;
    width: 1.1rem;
    height: 1.1rem;
  }
  .cta {
    align-self: flex-start;
    min-height: 44px;
    margin-top: 0.4rem;
    padding: 0.5rem 1.1rem;
    border-radius: 999px;
    background: var(--teal);
    color: var(--on-teal);
    font-weight: 700;
  }
  .cta:disabled {
    opacity: 0.55;
  }
  a.cta {
    display: inline-flex;
    align-items: center;
    text-decoration: none;
  }
  .sent {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.6rem;
    margin: 1rem 0 0.6rem;
    text-align: center;
  }
  .sent p {
    margin: 0;
    font-family: var(--font-serif);
    font-size: 1.3rem;
    color: var(--ink);
  }
  .sent__ico {
    width: 3rem;
    height: 3rem;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 1.3rem;
    background: var(--teal-wash);
    color: var(--teal-ink);
  }
  .banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem 0.9rem;
    margin: 0.4rem 0 1rem;
    padding: 0.9rem 1rem;
    border-radius: 16px;
    background: color-mix(in srgb, var(--caution) 12%, var(--card));
    border: 1px solid color-mix(in srgb, var(--caution) 35%, var(--line));
  }
  .banner__ico {
    font-size: 1.3rem;
    color: var(--caution);
  }
  .banner__text {
    flex: 1 1 14rem;
    min-width: 0;
  }
  .banner__text p {
    margin: 0;
    font-size: 0.92rem;
    line-height: 1.45;
    color: var(--ink-soft);
  }
  .banner__text .banner__title {
    font-weight: 700;
    color: var(--ink);
    margin-bottom: 0.15rem;
  }
  .banner .cta {
    margin-top: 0;
  }
</style>
