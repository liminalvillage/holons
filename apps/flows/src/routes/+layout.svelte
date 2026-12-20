<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // The shell, kept minimal: a borderless bar on top (back, where you are,
  // share, the menu) that floats over the navigator on the front page, the
  // page, and a small dock under the thumb. It also starts what every page needs
  // and none owns — the snapshot, the Pot's live counters, who is signed in,
  // the language and the palette.
  //
  // Once this device has opened more than one Pot the bar names the one on
  // screen — a tap lists them all (`PotSwitcher`) — and, while that is not
  // the home Pot, shows the one-tap way back to it. A link's `?pot=` is read
  // here: it shows that Pot for this visit and is then taken off the address.
  import "../app.css";
  import { onMount } from "svelte";
  import { page } from "$app/stores";
  import { afterNavigate, goto } from "$app/navigation";
  import BottomNav from "$lib/components/BottomNav.svelte";
  import FlowsLogo from "$lib/components/FlowsLogo.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import MenuSheet from "$lib/components/MenuSheet.svelte";
  import PotSwitcher from "$lib/components/PotSwitcher.svelte";
  import UnlockSheet from "$lib/components/UnlockSheet.svelte";
  import { initAuth } from "$lib/auth";
  import {
    goHome,
    loadSnapshot,
    nameFor,
    openPot,
    pots,
    showingArtizen,
    snapshot,
    toggleArtizen,
  } from "$lib/graph";
  import { resolveArtizenView } from "$lib/config";
  import { startI18n, t } from "$lib/i18n";
  import { loadPotLive } from "$lib/live";
  import { notice, shareLink, showNotice } from "$lib/notice";
  import { startTheme } from "$lib/theme";
  import { withParam } from "$lib/urls";
  import { orderVisited } from "$lib/visitedPots";

  let menu = false;
  /** The session cookie has been read: who is signed in is known. */
  let authed = false;

  onMount(() => {
    const stopI18n = startI18n();
    const stopTheme = startTheme();
    void loadSnapshot();
    void loadPotLive();
    void initAuth().finally(() => (authed = true));
    // Back on the network: whatever was missing may be there now.
    const online = () => {
      void loadSnapshot(true);
      void loadPotLive(true);
    };
    addEventListener("online", online);
    return () => {
      stopI18n();
      stopTheme();
      removeEventListener("online", online);
    };
  });

  const TABS = new Set(["/", "/me", "/search"]);
  $: deep = !TABS.has($page.url.pathname);
  /**
   * The flow fills the screen; the bar floats over it. With no map to draw
   * (no Pot yet, or still reading) the front page is a page like any other,
   * in the day or night palette the device asked for.
   */
  $: stage = $page.url.pathname === "/" && !!$snapshot.graph;

  // Back stays in the app: a shared link opened cold has nothing of ours
  // behind it (the history may hold another site, or a blank tab).
  // SvelteKit numbers its history entries; the one this visit landed on is
  // the floor. Above it, Back is ours; at it, Back would leave the app.
  const at = () => Number(history.state?.["sveltekit:history"]);
  let floor = NaN;
  afterNavigate(({ to }) => {
    if (Number.isNaN(floor)) floor = at();
    // A link that names a Pot shows that Pot (a first load already has: the
    // map began there). The address then lets go of it, so a reload — or a
    // tap on another Pot — is not argued with.
    const asked = to?.url.searchParams.get("pot")?.trim();
    if (!to || !asked) return;
    void openPot(asked);
    void goto(withParam(to.url, "pot", null) + to.url.hash, {
      replaceState: true,
      noScroll: true,
      keepFocus: true,
    });
  });

  // ── Which Pot is on screen ──
  let switcher = false;
  $: known = orderVisited($pots.visited, $pots.home);
  $: nameOfPot = (id: string) =>
    nameFor(id, known.find((p) => p.id === id)?.name);
  $: away = !!$pots.home && !!$pots.shown && $pots.shown !== $pots.home;
  /** One Pot known: the bar says nothing about Pots at all. */
  $: several = !$showingArtizen && !!$pots.shown && (away || known.length > 1);
  async function home() {
    void goHome();
    await goto("/");
  }
  // The Pot's live counters follow the Pot on screen.
  let liveFor = $pots.shown;
  $: if ($pots.shown !== liveFor) {
    liveFor = $pots.shown;
    void loadPotLive(true);
  }
  function back() {
    const here = at();
    if (Number.isFinite(here) && Number.isFinite(floor) && here > floor)
      history.back();
    else void goto("/");
  }

  /** A look at the whole Artizen map, and back to one's own pot. */
  const artizenView = resolveArtizenView();
  let switching = false;
  async function artizen() {
    switching = true;
    try {
      await goto("/", { noScroll: true });
      await toggleArtizen();
    } finally {
      switching = false;
    }
  }

  async function share() {
    const out = await shareLink(location.href, document.title);
    if (out === "copied") showNotice($t("share.copied"));
    else if (out === "failed") showNotice($t("share.failed"));
  }
</script>

<a class="skip" href="#main">{$t("nav.skip")}</a>

<header class="bar" class:over={stage}>
  {#if deep}
    <button class="tool" on:click={back} aria-label={$t("nav.back")}
      ><Icon name="arrow-left" /></button
    >
  {/if}
  <a class="brand" class:home={!deep} class:mark={several} href="/"
    ><FlowsLogo />{#if several}<span class="sr-only">Flows</span>{:else}<b
        >Flows</b
      >{/if}</a
  >
  {#if several}
    <button
      class="pot"
      class:away
      aria-haspopup="dialog"
      aria-label={$t("pots.switch", { name: nameOfPot($pots.shown) })}
      on:click={() => (switcher = true)}
      ><span>{nameOfPot($pots.shown)}</span><Icon name="chevron-down" /></button
    >
    {#if away}
      <button
        class="gohome"
        aria-label={$t("pots.backHome", { name: nameOfPot($pots.home) })}
        on:click={home}
        ><Icon name="home" /><span
          >{$t("pots.backHomeShort", { name: nameOfPot($pots.home) })}</span
        ></button
      >
    {/if}
    <span class="gap"></span>
  {/if}
  {#if artizenView}
    <button
      class="view"
      class:on={$showingArtizen}
      aria-pressed={$showingArtizen}
      disabled={switching}
      on:click={artizen}
      >{$showingArtizen ? $t("artizen.back") : $t("artizen.show")}</button
    >
  {/if}
  <button class="tool" on:click={share} aria-label={$t("share.action")}
    ><Icon name="share" /></button
  >
  <button
    class="tool"
    on:click={() => (menu = true)}
    aria-label={$t("menu.title")}
    aria-haspopup="dialog"><Icon name="person" /></button
  >
</header>

<main id="main" tabindex="-1" class:stage>
  <slot />
</main>

<BottomNav />

{#if menu}
  <MenuSheet on:close={() => (menu = false)} />
{/if}
{#if switcher}
  <PotSwitcher on:close={() => (switcher = false)} />
{/if}

<UnlockSheet ready={authed} />

<div class="toast" role="status" aria-live="polite">
  {#if $notice}<span>{$notice}</span>{/if}
</div>

<style>
  .skip {
    position: absolute;
    left: -999px;
    top: 0;
    z-index: 100;
    background: var(--card);
    padding: 12px 16px;
    border-radius: 0 0 12px 0;
    font-weight: 700;
  }
  .skip:focus {
    left: 0;
  }
  .bar {
    position: sticky;
    top: 0;
    z-index: 20;
    display: flex;
    align-items: center;
    gap: 2px;
    min-height: 56px;
    padding: env(safe-area-inset-top) max(6px, env(safe-area-inset-right)) 0
      max(6px, env(safe-area-inset-left));
    background: color-mix(in srgb, var(--paper) 92%, transparent);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
  }
  .bar.over {
    position: fixed;
    left: 0;
    right: 0;
    background: transparent;
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    border-bottom: 0;
    color: #e6f3f1;
  }
  .bar.over .tool,
  .bar.over .brand {
    color: #e6f3f1;
  }
  .tool {
    width: var(--tap);
    height: var(--tap);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 1.3rem;
    color: var(--ink-soft);
    border-radius: 999px;
    flex: 0 0 auto;
  }
  .view {
    flex: 0 0 auto;
    min-height: 36px;
    padding: 0 14px;
    margin-right: 4px;
    border-radius: 999px;
    border: 1.5px solid currentColor;
    font-size: 0.84rem;
    font-weight: 700;
    color: var(--teal-ink);
    white-space: nowrap;
  }
  .view.on {
    background: var(--teal);
    border-color: var(--teal);
    color: var(--on-teal);
  }
  .bar.over .view:not(.on) {
    color: #e6f3f1;
  }
  .brand {
    flex: 1 1 auto;
    display: inline-flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    font-size: 1.05rem;
    font-weight: 500;
    color: var(--ink);
    text-decoration: none;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .brand.home {
    padding-left: 10px;
  }
  /* With the Pot named beside it, the mark alone is the brand. */
  .brand.mark {
    flex: 0 0 auto;
    padding-right: 6px;
  }
  .gap {
    flex: 1 1 0;
  }
  .pot {
    flex: 0 1 auto;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 44px;
    padding: 0 8px 0 12px;
    border-radius: 999px;
    font-size: 0.95rem;
    font-weight: 700;
    color: var(--ink);
  }
  .pot span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pot :global(.icon) {
    flex: 0 0 auto;
    opacity: 0.7;
  }
  /* Looking at a Pot that is not home: the name wears a quiet outline. */
  .pot.away {
    border: 1.5px solid color-mix(in srgb, currentColor 45%, transparent);
  }
  .gohome {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-width: 44px;
    min-height: 44px;
    margin-left: 2px;
    padding: 0 10px;
    border-radius: 999px;
    font-size: 0.84rem;
    font-weight: 700;
    color: var(--teal-ink);
    white-space: nowrap;
  }
  .gohome :global(.icon) {
    font-size: 1.2rem;
  }
  .gohome span {
    display: none;
  }
  @media (min-width: 640px) {
    .gohome span {
      display: inline;
      max-width: 16rem;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  }
  .bar.over .pot,
  .bar.over .gohome {
    color: #e6f3f1;
  }
  .brand :global(.logo) {
    font-size: 1.75rem;
  }
  .brand b {
    font-weight: 800;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  main {
    width: min(46rem, 100%);
    margin: 0 auto;
    padding: 20px max(var(--gutter), env(safe-area-inset-right))
      calc(var(--nav-h) + env(safe-area-inset-bottom) + 28px)
      max(var(--gutter), env(safe-area-inset-left));
    outline: none;
  }
  main.stage {
    width: 100%;
    padding: 0;
  }
  .toast {
    position: fixed;
    left: 0;
    right: 0;
    bottom: calc(var(--nav-h) + env(safe-area-inset-bottom) + 12px);
    z-index: 60;
    display: flex;
    justify-content: center;
    pointer-events: none;
    padding: 0 var(--gutter);
  }
  .toast span {
    background: var(--ink);
    color: var(--paper);
    padding: 10px 16px;
    border-radius: 999px;
    font-size: 0.92rem;
    font-weight: 600;
    box-shadow: var(--shadow-soft);
  }
</style>
