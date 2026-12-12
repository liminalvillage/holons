<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  import Icon from "$lib/components/Icon.svelte";
  import Identicon from "$lib/components/Identicon.svelte";
  import {
    visibleTabs,
    activeTab,
    selectTab,
    togglePin,
    pinnedTab,
    holonId,
    holonName,
    brandLogo,
    userMenuOpen,
    searchQuery,
    searchFacets,
    searchSuggestions,
    facetHolonName,
    toggleFacet,
    clearSearch,
    now,
    autoRotates,
    rotating,
    flipProgress,
    reorderTabs,
    hiddenTabs,
    setTabShown,
    appService,
    boardGated,
    joinPage,
  } from "$lib/stores";
  import { page } from "$app/stores";
  import { hrefForPage } from "$lib/tabroute";
  import { tabLabel, type TabId } from "$lib/stores";
  import { moveId } from "$lib/taborder";
  import { noteColor } from "$lib/palette";
  import { currentUser, displayName } from "$lib/auth";
  import { fedRequests } from "$lib/fedrequests";
  import { myHolonOpen } from "$lib/myholon";
  import { joinAsks } from "$lib/joinasks";
  import { requestClose } from "$lib/dock";
  import { resolveAddTipSeen, markAddTipSeen } from "$lib/config";
  import { t, lang, locale } from "$lib/i18n";
  import { onMount, tick } from "svelte";
  import StatusConfirm from "./StatusConfirm.svelte";

  // ── Hold to edit, drag to reorder, ✕ to remove, + to add ──────────────────
  // One press on a tab can mean three things: a tap opens the view; a hold
  // (~half a second, still) lifts the tab and puts the strip in edit mode —
  // every tab grows a ✕ that hides it (the Settings switch for that tab
  // flips with it, both write `setTabShown`); a drag — straight away with a
  // mouse, after the hold on touch, so a quick swipe still scrolls the strip
  // — carries the tab to a new slot, and that order persists
  // (`reorderTabs`). Edit mode ends on a tap anywhere else or when the screen
  // is left unattended. A hold or a drag swallows the click that follows, so no
  // gesture both rearranges and navigates. Pinning lives on the active
  // tab's pin button.
  const LONG_PRESS_MS = 480;
  const DRAG_SLOP = 6;
  const SWAP_GUARD_MS = 180;
  let pressTimer: ReturnType<typeof setTimeout> | null = null;
  let pressId: TabId | null = null;
  let pressX = 0;
  let armed = false; // the tab is lifted: a move now reorders
  let held = false; // the hold fired (a release in place pins)
  let dragId: TabId | null = null;
  let swallowClick = false;
  let lastSwap: { id: string; t: number } | null = null;
  let nav: HTMLElement;
  let strip: HTMLElement;
  let editing = false;
  // The "+" at the strip's end lists the tabs not on it; picking one shows
  // it. Status passes through its framing modal first, like in Settings.
  let addOpen = false;
  let statusConfirmOpen = false;

  // ── The holon's name, behind its mark ────────────────────────────────────
  // Where the header has no room for the name (a phone drops the wordmark;
  // a caretaker's logo replaces it), the mark alone stands for the holon. A
  // tap on it — or a mouse resting on it — says which holon this is, in a
  // small bubble under the mark. It goes on the next press anywhere, or by
  // itself after a moment. Where the name is already on screen there is
  // nothing to add, so the mark stays quiet.
  const NAME_TIP_MS = 4000;
  let brandEl: HTMLElement;
  let wordEl: HTMLElement | undefined;
  let nameTip = false;
  let nameTipTimer: ReturnType<typeof setTimeout> | null = null;
  function nameHidden(): boolean {
    return !!$holonName && (!wordEl || wordEl.offsetWidth === 0);
  }
  function hideNameTip() {
    if (nameTipTimer) clearTimeout(nameTipTimer);
    nameTipTimer = null;
    nameTip = false;
  }
  function showNameTip(linger: boolean) {
    hideNameTip();
    if (!nameHidden()) return;
    nameTip = true;
    if (linger) nameTipTimer = setTimeout(hideNameTip, NAME_TIP_MS);
  }
  function onBrandEnter(e: PointerEvent) {
    if (e.pointerType === "mouse") showNameTip(false);
  }
  function onBrandLeave(e: PointerEvent) {
    if (e.pointerType === "mouse") hideNameTip();
  }
  // A tap toggles; a mouse click on a mark already showing its name keeps it.
  function onBrandClick() {
    if (nameTip && nameTipTimer) hideNameTip();
    else showNameTip(true);
  }

  // ── First-visit callout for the "+" ──────────────────────────────────────
  // Nothing on the board says what the "+" is for, so the first board a
  // device shows carries a small bubble under it: this is where you add the
  // hub's community tools. It appears once the strip has painted (a beat
  // after mount, so it rises rather than pops), goes on the first tap
  // anywhere — the "+" itself included — and is then remembered as seen, so
  // it never comes back on that device. Only offered while there IS a "+"
  // (some tab is hidden) and the kiosk is awake.
  let addTip = false;
  const ADD_TIP_MS = 12_000;
  let addTipTimer: ReturnType<typeof setTimeout> | null = null;
  function dismissAddTip() {
    if (addTipTimer) clearTimeout(addTipTimer);
    addTipTimer = null;
    if (!addTip) return;
    addTip = false;
    markAddTipSeen();
  }

  function haptic() {
    try {
      navigator.vibrate?.(15);
    } catch {
      /* haptics are best-effort */
    }
  }

  function onTabDown(e: PointerEvent, id: TabId) {
    if (e.button != null && e.button !== 0) return;
    cancelPress();
    swallowClick = false;
    pressId = id;
    pressX = e.clientX;
    held = false;
    armed = e.pointerType === "mouse";
    pressTimer = setTimeout(() => {
      held = true;
      armed = true;
      dragId = id; // lifted, so the hold reads as a grab
      editing = true;
      addOpen = false;
      haptic();
    }, LONG_PRESS_MS);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("touchmove", onTouchMove, { passive: false });
  }

  // Pointer events can't stop the strip's own horizontal pan once the browser
  // has the gesture — it fires pointercancel and the drag dies. A non-passive
  // touchmove listener can: swallowing moves once the hold armed the tab keeps
  // the browser from ever starting the scroll.
  function onTouchMove(e: TouchEvent) {
    if (armed) e.preventDefault();
  }

  function cancelPress() {
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = null;
    pressId = null;
    armed = false;
    held = false;
    dragId = null;
    lastSwap = null;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    window.removeEventListener("touchmove", onTouchMove);
  }

  function onMove(e: PointerEvent) {
    if (!pressId) return;
    if (!dragId) {
      if (!armed) return; // touch, before the hold: the strip scrolls
      if (Math.abs(e.clientX - pressX) < DRAG_SLOP) return;
      if (pressTimer) clearTimeout(pressTimer);
      pressTimer = null;
      dragId = pressId;
    } else if (!held && Math.abs(e.clientX - pressX) < DRAG_SLOP) {
      return;
    }
    if (held && Math.abs(e.clientX - pressX) >= DRAG_SLOP) held = false;
    // Where the pointer sits among the OTHER tabs decides the slot. A tab
    // that just swapped is ignored briefly — tabs of unequal width would
    // otherwise swap back and forth under a still pointer.
    const order = $visibleTabs.map((t) => t.id);
    const els = Array.from(
      nav.querySelectorAll<HTMLElement>("[data-tab]"),
    ).filter((el) => el.dataset.tab !== dragId);
    let index = els.length;
    for (let i = 0; i < els.length; i++) {
      const r = els[i].getBoundingClientRect();
      if (e.clientX < r.left + r.width / 2) {
        index = i;
        break;
      }
    }
    const next = moveId(order, dragId, index);
    const from = order.indexOf(dragId);
    if (next.indexOf(dragId) === from) return;
    const neighbour = els[Math.min(index, els.length - 1)]?.dataset.tab ?? "";
    if (
      lastSwap?.id === neighbour &&
      performance.now() - lastSwap.t < SWAP_GUARD_MS
    )
      return;
    lastSwap = { id: neighbour, t: performance.now() };
    reorderTabs(next as TabId[]);
    // Dragging against an edge of an overflowing strip nudges it along.
    const edge = 40;
    const box = nav.getBoundingClientRect();
    if (e.clientX < box.left + edge) nav.scrollLeft -= 12;
    else if (e.clientX > box.right - edge) nav.scrollLeft += 12;
  }

  function onUp() {
    const dragged = dragId != null && !held;
    // The click that closes out a hold or drag must not navigate. It arrives
    // right after this event (if at all — a moved touch fires none), so the
    // flag lasts one turn and never eats the next honest tap.
    swallowClick = held || dragged;
    if (swallowClick) setTimeout(() => (swallowClick = false), 0);
    cancelPress();
  }

  function onTabClick(id: TabId) {
    if (swallowClick) {
      swallowClick = false; // this click closes out a hold or drag; don't navigate
      return;
    }
    selectTab(id);
    editing = false;
  }

  function removeTab(id: TabId) {
    if ($visibleTabs.length <= 1) return; // the strip never empties
    setTabShown(id, false);
  }

  function addTab(id: TabId) {
    addOpen = false;
    if (id === "status") {
      statusConfirmOpen = true;
      return;
    }
    setTabShown(id, true);
  }

  // A press anywhere off the strip leaves edit mode and closes the "+" menu.
  // Any press at all retires the first-visit callout.
  function onWindowDown(e: PointerEvent) {
    dismissAddTip();
    if (nameTip && !brandEl?.contains(e.target as Node)) hideNameTip();
    if (!editing && !addOpen) return;
    if (strip?.contains(e.target as Node)) return;
    editing = false;
    addOpen = false;
  }
  $: if ($rotating) {
    editing = false;
    addOpen = false;
    // A callout nobody was there to read is not spent: it waits for the
    // next visit rather than being marked seen.
    addTip = false;
    hideNameTip();
  }

  // ── Fit: names when they fit, glyphs alone when they don't, then scroll ──
  // The strip measures itself with the labels on; if that overflows the width
  // the tabs drop to icons (the phone layout), and if even the icons overflow
  // the strip scrolls sideways. Re-measured when the tabs, the language, or
  // the width change.
  // On a wide screen the strip first tries the header's own row (`merged`,
  // see the CSS): brand | tabs | search | account. Two rows of chrome spend
  // a fifth of a desktop's height before the board starts, and the top row
  // is mostly empty. The names keep priority over the merge, though: if they
  // don't fit in the room the row leaves them, the strip drops back beneath
  // the header at full width, where they do — icons-alone is a phone's
  // layout, not a desktop's.
  const WIDE = "(min-width: 1280px)";
  let compact = false;
  let merged = false;
  let fitWidth = 0;
  let fitRun = 0;
  async function fit() {
    if (!nav) return;
    const run = ++fitRun;
    compact = false;
    merged = typeof window !== "undefined" && window.matchMedia(WIDE).matches;
    await tick();
    if (!nav || run !== fitRun) return;
    if (merged && overflows()) {
      merged = false;
      await tick();
      if (!nav || run !== fitRun) return;
    }
    compact = overflows();
    fitWidth = nav.clientWidth;
  }
  // Overflow is judged from layout widths, not `scrollWidth`: a tab mid-flip
  // carries a transform toward where it was, which scrollWidth counts and
  // would read as overflow. offsetWidth rounds to whole pixels, so allow a
  // half-pixel per tab before calling it overflow.
  function overflows(): boolean {
    if (!nav) return false;
    const gap = parseFloat(getComputedStyle(nav).columnGap) || 0;
    let need = 0;
    let n = 0;
    for (const el of Array.from(nav.children) as HTMLElement[]) {
      const cs = getComputedStyle(el);
      need +=
        el.offsetWidth +
        (parseFloat(cs.marginLeft) || 0) +
        (parseFloat(cs.marginRight) || 0);
      n++;
    }
    need += gap * Math.max(0, n - 1);
    return need > nav.clientWidth + Math.ceil(n / 2) + 1;
  }
  $: ($visibleTabs, $locale, void fit());
  onMount(() => {
    const ro = new ResizeObserver(() => {
      if (nav && nav.clientWidth !== fitWidth) void fit();
    });
    ro.observe(nav);
    // Crossing the wide breakpoint re-decides the merge even when the strip's
    // own width happens not to change.
    const wide = window.matchMedia(WIDE);
    const onWide = () => void fit();
    wide.addEventListener("change", onWide);
    if (!resolveAddTipSeen()) {
      addTipTimer = setTimeout(() => {
        addTipTimer = null;
        if (!$hiddenTabs.length || $rotating || $appService) return;
        addTip = true;
        // Read, not waited on: it retires by itself after a while, so a
        // board nobody touches does not keep its pills covered.
        addTipTimer = setTimeout(dismissAddTip, ADD_TIP_MS);
      }, 900);
    }
    return () => {
      ro.disconnect();
      wide.removeEventListener("change", onWide);
      if (addTipTimer) clearTimeout(addTipTimer);
      if (nameTipTimer) clearTimeout(nameTipTimer);
    };
  });

  // The active tab always stays in view on an overflowing strip.
  async function reveal(id: TabId) {
    await tick();
    const el = nav?.querySelector<HTMLElement>(`[data-tab="${id}"]`);
    if (!el || !nav) return;
    const box = nav.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const left = r.left - box.left + nav.scrollLeft;
    const right = left + r.width;
    if (left < nav.scrollLeft) nav.scrollTo({ left, behavior: "smooth" });
    else if (right > nav.scrollLeft + nav.clientWidth)
      nav.scrollTo({ left: right - nav.clientWidth, behavior: "smooth" });
  }
  $: if (nav && !dragId) void reveal($activeTab);

  // The search bar is also the filter bar. Focusing it opens a dropdown of
  // holon, category and people chips; each tap toggles one on or off, and
  // every chip that is on sits in the bar as a token (tap it to drop it,
  // Backspace in an empty field drops the last). Typed text narrows the
  // chips too, and picking one turns the text into that token. Chip taps
  // preventDefault on pointerdown so the input never blurs (blur is what
  // closes the panel — tapping anywhere else dismisses it).
  type Facet = "holons" | "categories" | "people";
  let searchFocused = false;
  let searchInput: HTMLInputElement;
  // What waits for this board's admins, in words (empty: nothing).
  $: waiting = [
    $fedRequests.length
      ? $t("fed.requestsBadge", { n: $fedRequests.length })
      : "",
    $joinAsks.length ? $t("members.asksBadge", { n: $joinAsks.length }) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  $: typed = $searchQuery.trim().toLowerCase();
  const hit = (label: string) => !typed || label.toLowerCase().includes(typed);
  $: holonName$ = $facetHolonName;
  // The holon chips only earn their row when there is a choice (or one is on).
  $: holonChips =
    $searchSuggestions.holons.length > 1 || $searchFacets.holons.length
      ? $searchSuggestions.holons
          .map((h) => ({ id: h.id, name: holonName$(h.id) }))
          .filter((h) => hit(h.name))
      : [];
  $: categoryChips = $searchSuggestions.categories.filter(hit);
  $: peopleChips = $searchSuggestions.people.filter(hit);
  $: suggestOpen =
    searchFocused &&
    (holonChips.length > 0 ||
      categoryChips.length > 0 ||
      peopleChips.length > 0);
  $: tokens = [
    ...$searchFacets.holons.map((v) => ({
      kind: "holons" as Facet,
      value: v,
      label: holonName$(v),
    })),
    ...$searchFacets.categories.map((v) => ({
      kind: "categories" as Facet,
      value: v,
      label: v,
    })),
    ...$searchFacets.people.map((v) => ({
      kind: "people" as Facet,
      value: v,
      label: v,
    })),
  ];
  $: searching = $searchQuery !== "" || tokens.length > 0;
  // Once the screen is left unattended, release focus so the panel doesn't
  // linger and the field re-opens cleanly on the next tap.
  $: if ($rotating && searchInput) searchInput.blur();

  const isOn = (kind: Facet, value: string) =>
    $searchFacets[kind].some((v) => v.toLowerCase() === value.toLowerCase());

  function pick(kind: Facet, value: string) {
    const adding = !isOn(kind, value);
    toggleFacet(kind, value);
    if (adding && typed) searchQuery.set("");
  }

  function onSearchKey(e: KeyboardEvent) {
    if (e.key === "Backspace" && $searchQuery === "" && tokens.length) {
      const last = tokens[tokens.length - 1];
      toggleFacet(last.kind, last.value);
    }
  }

  $: timeLabel = $now.toLocaleTimeString($locale, {
    hour: "2-digit",
    minute: "2-digit",
  });
  $: dateLabel = $now.toLocaleDateString($locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  // The header names the holon by ITS name — there is no caretaker override —
  // and marks it with its identicon, the same mark its dock orb wears. An
  // uploaded logo (an image) replaces both.

  // If the active tab is hidden (e.g. the library just emptied), fall back to
  // the first visible tab without counting it as a user interaction.
  $: if (
    $visibleTabs.length &&
    !$visibleTabs.some((t) => t.id === $activeTab)
  ) {
    activeTab.set($visibleTabs[0].id);
  }
</script>

<!-- `solo`: a Telegram Mini App for one service (miniapp.ts) — the hub's
     name, search and you; no strip, clock or window close to leave it by. -->
<header
  class="bar"
  class:merged
  class:solo={$appService != null}
  class:gated={$boardGated}
  class:suggest-open={suggestOpen || addOpen || addTip || nameTip}
>
  <div class="top">
    <!-- The holon's name opens its front page (its DNA): who it is, before
         what it does. Not on a Mini App for one service. A mouse resting on
         a mark whose name is hidden shows the name in a bubble. -->
    {#if $holonId && $appService == null}
      <a
        class="brand brand--link"
        href={hrefForPage($page.url, "dna")}
        aria-current={$joinPage === "front" ? "page" : undefined}
        title={$t("front.open", { holon: $holonName || $holonId })}
        bind:this={brandEl}
        on:pointerenter={onBrandEnter}
        on:pointerleave={onBrandLeave}
      >
        {#if $brandLogo}
          <img class="logo" src={$brandLogo} alt={$holonName || "Kiosk"} />
        {:else}
          <Identicon class="mark" seed={$holonId} />
          <span class="wordmark" bind:this={wordEl}
            >{$holonName || "kiosk"}</span
          >
        {/if}
        {#if nameTip && $holonName}
          <span class="nametip" role="tooltip">{$holonName}</span>
        {/if}
      </a>
    {:else}
      <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
      <div
        class="brand"
        bind:this={brandEl}
        on:pointerenter={onBrandEnter}
        on:pointerleave={onBrandLeave}
        on:click={onBrandClick}
      >
        {#if $brandLogo}
          <img class="logo" src={$brandLogo} alt={$holonName || "Kiosk"} />
        {:else}
          {#if $holonId}<Identicon class="mark" seed={$holonId} />{/if}
          <span class="wordmark" bind:this={wordEl}
            >{$holonName || "kiosk"}</span
          >
        {/if}
        {#if nameTip && $holonName}
          <span class="nametip" role="tooltip">{$holonName}</span>
        {/if}
      </div>
    {/if}

    <div class="search">
      <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
      <div class="search__field" on:click={() => searchInput?.focus()}>
        <svg
          class="search__icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="7" stroke-width="2" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" stroke-width="2" />
        </svg>
        {#each tokens as tok (tok.kind + ":" + tok.value)}
          <button
            type="button"
            class="token"
            style={tok.kind === "categories"
              ? `--dot: ${noteColor(tok.value)}`
              : undefined}
            aria-label={$t("tabbar.removeFilter", { name: tok.label })}
            on:pointerdown|preventDefault
            on:click|stopPropagation={() => toggleFacet(tok.kind, tok.value)}
          >
            {#if tok.kind === "categories"}<span class="chip__dot"></span>
            {:else if tok.kind === "holons"}{#if tok.value || $holonId}<Identicon
                  class="token__mark"
                  seed={tok.value || $holonId || ""}
                />{/if}
            {/if}<span class="token__label">{tok.label}</span><span
              class="token__x"
              aria-hidden="true">&times;</span
            >
          </button>
        {/each}
        <input
          type="search"
          class="search__input"
          placeholder={tokens.length ? "" : $t("tabbar.search")}
          aria-label={$t("tabbar.searchAria")}
          autocomplete="off"
          autocorrect="off"
          autocapitalize="off"
          spellcheck="false"
          bind:value={$searchQuery}
          bind:this={searchInput}
          on:focus={() => (searchFocused = true)}
          on:blur={() => (searchFocused = false)}
          on:keydown={onSearchKey}
        />
        {#if searching}
          <button
            type="button"
            class="search__clear"
            on:pointerdown|preventDefault
            on:click|stopPropagation={clearSearch}
            aria-label={$t("tabbar.clearSearch")}>&times;</button
          >
        {/if}
      </div>

      {#if suggestOpen}
        <div
          class="suggest"
          role="listbox"
          aria-multiselectable="true"
          aria-label={$t("tabbar.suggestions")}
        >
          {#if holonChips.length}
            <div class="suggest__group">{$t("tabbar.holons")}</div>
            <div class="suggest__chips">
              {#each holonChips as h (h.id)}
                <button
                  type="button"
                  class="chip"
                  role="option"
                  aria-selected={isOn("holons", h.id)}
                  class:on={$searchFacets.holons.includes(h.id)}
                  on:pointerdown|preventDefault
                  on:click={() => pick("holons", h.id)}
                >
                  {#if h.id || $holonId}<Identicon
                      class="chip__mark"
                      seed={h.id || $holonId || ""}
                    />{/if}{h.name}
                </button>
              {/each}
            </div>
          {/if}
          {#if categoryChips.length}
            <div class="suggest__group">{$t("tabbar.categories")}</div>
            <div class="suggest__chips">
              {#each categoryChips as cat (cat)}
                <button
                  type="button"
                  class="chip"
                  role="option"
                  aria-selected={$searchFacets.categories.some(
                    (v) => v.toLowerCase() === cat.toLowerCase(),
                  )}
                  class:on={$searchFacets.categories.some(
                    (v) => v.toLowerCase() === cat.toLowerCase(),
                  )}
                  style="--dot: {noteColor(cat)}"
                  on:pointerdown|preventDefault
                  on:click={() => pick("categories", cat)}
                >
                  <span class="chip__dot"></span>{cat}
                </button>
              {/each}
            </div>
          {/if}
          {#if peopleChips.length}
            <div class="suggest__group">{$t("tabbar.people")}</div>
            <div class="suggest__chips">
              {#each peopleChips as person (person)}
                <button
                  type="button"
                  class="chip"
                  role="option"
                  aria-selected={$searchFacets.people.some(
                    (v) => v.toLowerCase() === person.toLowerCase(),
                  )}
                  class:on={$searchFacets.people.some(
                    (v) => v.toLowerCase() === person.toLowerCase(),
                  )}
                  on:pointerdown|preventDefault
                  on:click={() => pick("people", person)}
                >
                  <span class="chip__face"
                    >{person.replace(/^@/, "")[0]?.toUpperCase() ?? "·"}</span
                  >{person}
                </button>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    </div>

    <div class="right">
      <button
        class="account"
        class:in={$currentUser != null}
        on:click={() => userMenuOpen.set(true)}
        aria-label={[
          $t("tabbar.menu"),
          $currentUser && $myHolonOpen
            ? $t("menu.myHolonOpen", { n: $myHolonOpen })
            : "",
          waiting,
        ]
          .filter(Boolean)
          .join(" — ")}
      >
        {#if waiting}<span class="badge" aria-hidden="true"></span>{/if}
        <!-- What is still open in your own holon, on your face. -->
        {#if $currentUser && $myHolonOpen}<span class="alert" aria-hidden="true"
            >{$myHolonOpen > 99 ? "99+" : $myHolonOpen}</span
          >{/if}
        {#if $currentUser}
          {#if $currentUser.photo_url}
            <img src={$currentUser.photo_url} alt="" />
          {:else}
            <span class="initial"
              >{$currentUser.first_name?.[0]?.toUpperCase() ?? "·"}</span
            >
          {/if}
          <span class="who">{displayName($currentUser)}</span>
        {:else}
          <span class="tg"><Icon name="star" /></span><span class="who"
            >{$t("tabbar.login")}</span
          >
        {/if}
      </button>
      <div class="clock">
        <span class="time">{timeLabel}</span>
        <span class="date">{dateLabel}</span>
      </div>
      <!-- The window's close control: the whole board shrinks into its circle
           on the dock (see DockView / the layout's morph). -->
      <button
        class="winclose"
        on:click={requestClose}
        aria-label={$t("dock.close")}
        title={$t("dock.close")}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          aria-hidden="true"
        >
          <line
            x1="6"
            y1="6"
            x2="18"
            y2="18"
            stroke-width="2.4"
            stroke-linecap="round"
          />
          <line
            x1="18"
            y1="6"
            x2="6"
            y2="18"
            stroke-width="2.4"
            stroke-linecap="round"
          />
        </svg>
      </button>
    </div>
  </div>

  <div class="strip" bind:this={strip}>
    <nav
      class="tabs"
      class:compact
      class:editing
      class:dragging={dragId != null}
      aria-label={$t("tabbar.views")}
      bind:this={nav}
    >
      {#each $visibleTabs as tab (tab.id)}
        <button
          class="tab"
          class:active={$activeTab === tab.id}
          class:pinned={$pinnedTab === tab.id}
          class:lifted={dragId === tab.id}
          data-tab={tab.id}
          aria-current={$activeTab === tab.id}
          aria-pressed={$pinnedTab === tab.id}
          title={$pinnedTab === tab.id
            ? $t("tabbar.pinnedHint")
            : $t("tabbar.holdHint")}
          on:click={() => onTabClick(tab.id)}
          on:pointerdown={(e) => onTabDown(e, tab.id)}
          on:contextmenu={(e) => {
            if (armed) e.preventDefault();
          }}
        >
          <!-- Edit mode: the ✕ hides this tab (never the last one). A stopped
               pointerdown keeps it from arming a hold or a drag. -->
          {#if editing && $visibleTabs.length > 1}
            <span
              class="xbtn"
              role="button"
              tabindex="0"
              aria-label={$t("tabbar.removeTab", {
                tab: tabLabel(tab, $t, $lang),
              })}
              title={$t("tabbar.removeTab", { tab: tabLabel(tab, $t, $lang) })}
              on:pointerdown|stopPropagation
              on:click|stopPropagation={() => removeTab(tab.id)}
              on:keydown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  e.stopPropagation();
                  removeTab(tab.id);
                }
              }}>&times;</span
            >
          {/if}
          <span class="glyph"><Icon name={tab.icon} /></span>
          <span class="label">{tabLabel(tab, $t, $lang)}</span>
          <!-- Pin affordance: the active tab always shows a pin — muted while
             unpinned (tap to park the kiosk here), accent once pinned. A
             stopped pointerdown keeps it from arming the long-press timer. -->
          {#if $pinnedTab === tab.id || $activeTab === tab.id}
            <span
              class="pinbtn"
              class:on={$pinnedTab === tab.id}
              role="button"
              tabindex="0"
              aria-label={$pinnedTab === tab.id
                ? $t("tabbar.unpinTab", { tab: tabLabel(tab, $t, $lang) })
                : $t("tabbar.pinTab", { tab: tabLabel(tab, $t, $lang) })}
              title={$pinnedTab === tab.id
                ? $t("tabbar.unpinView")
                : $t("tabbar.pinView")}
              on:pointerdown|stopPropagation
              on:click|stopPropagation={() => togglePin(tab.id)}
              on:keydown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  e.stopPropagation();
                  togglePin(tab.id);
                }
              }}
            >
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path
                  d="M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z"
                />
              </svg>
            </span>
          {/if}
          {#if $pinnedTab !== tab.id && $activeTab === tab.id && $autoRotates}
            <span class="rail">
              <span
                class="fill"
                class:paused={!$rotating}
                style="transform: scaleX({$rotating ? $flipProgress : 1});"
              ></span>
            </span>
          {/if}
        </button>
      {/each}
      {#if $hiddenTabs.length}
        <!-- Sticks to the strip's right edge, so it stays reachable while
             the tabs scroll under it. -->
        <button
          class="add"
          class:open={addOpen}
          aria-label={$t("tabbar.addTab")}
          title={$t("tabbar.addTab")}
          aria-expanded={addOpen}
          aria-describedby={addTip ? "addtip" : undefined}
          on:click={() => {
            dismissAddTip();
            addOpen = !addOpen;
            editing = false;
          }}>+</button
        >
      {/if}
    </nav>

    {#if addTip && $hiddenTabs.length}
      <!-- Click-through: the bubble sits over the view pills, so the press
           that retires it (the window handler) must still reach whatever
           is under it — a first tap is never spent on the hint. -->
      <div class="addtip" id="addtip" role="tooltip">
        <span class="addtip__plus" aria-hidden="true">+</span>
        <span>{$t("tabbar.addHint")}</span>
      </div>
    {/if}

    {#if addOpen && $hiddenTabs.length}
      <div class="addmenu" role="menu" aria-label={$t("tabbar.addMenu")}>
        <div class="addmenu__title">{$t("tabbar.addMenu")}</div>
        {#each $hiddenTabs as tab (tab.id)}
          <button
            type="button"
            class="addmenu__item"
            role="menuitem"
            on:click={() => addTab(tab.id)}
          >
            <span class="glyph"><Icon name={tab.icon} /></span>
            <span>{tabLabel(tab, $t, $lang)}</span>
          </button>
        {/each}
      </div>
    {/if}
  </div>
</header>

<svelte:window on:pointerdown={onWindowDown} />

{#if statusConfirmOpen}
  <StatusConfirm
    on:close={() => (statusConfirmOpen = false)}
    on:accept={() => {
      statusConfirmOpen = false;
      setTabShown("status", true);
    }}
  />
{/if}

<style>
  /* A page stands in for the board (boardGated: front, walk, onboarding):
     the holon's name and you, nothing to search, switch to or set up. */
  .bar.gated .strip,
  .bar.gated .search {
    display: none;
  }
  .bar.solo .strip,
  .bar.solo .clock,
  .bar.solo .winclose {
    display: none;
  }

  .bar {
    flex: 0 0 auto;
    /* Sides align with the surface's frame below (`--frame` on .kiosk). */
    padding: 0.7rem var(--frame, 0.4rem) 0;
    overflow: hidden;
  }
  /* The bar clips its contents; while the suggestion panel, the "+" menu or
     its first-visit callout is open it must be allowed to hang below the
     header. */
  .bar.suggest-open {
    overflow: visible;
  }

  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
  }
  .brand {
    align-self: center;
    display: flex;
    align-items: center;
    min-height: 2.6rem; /* matches the account chip so the row is balanced */
    position: relative;
  }
  /* The holon's name, under its mark, where the header itself has no room
     for it. Click-through, like the "+" callout: it never eats a press. */
  .nametip {
    position: absolute;
    top: calc(100% + 0.55rem);
    left: 0;
    z-index: 40;
    max-width: min(18rem, calc(100vw - 2rem));
    padding: 0.5rem 0.8rem;
    border-radius: 12px;
    background: var(--teal-deep);
    color: var(--on-teal);
    font-size: 0.92rem;
    font-weight: 700;
    line-height: 1.25;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    box-shadow:
      var(--shadow-soft),
      0 12px 32px rgba(0, 0, 0, 0.18);
    animation: kiosk-rise 0.2s ease both;
    pointer-events: none;
  }
  .brand--link {
    min-height: 44px;
    border-radius: 12px;
    text-decoration: none;
    color: inherit;
    -webkit-tap-highlight-color: transparent;
  }
  .brand--link:focus-visible {
    outline: 2px solid var(--teal-ink);
    outline-offset: 3px;
  }
  .brand--link:hover .wordmark {
    text-decoration: underline;
    text-decoration-thickness: 1px;
    text-underline-offset: 0.2em;
  }
  .right {
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }

  /* Search field: a clean pill centered between the brand and the account,
     above the tabs and the board it filters. */
  .search {
    position: relative;
    flex: 1 1 auto;
    min-width: 0;
    max-width: 26rem;
    margin: 0 0.5rem;
    display: flex;
    align-items: center;
  }
  /* The field is the pill: the tokens of the chips that are on, then the
     text. Tokens scroll sideways once they outgrow it, so the text keeps
     its room. */
  .search__field {
    width: 100%;
    height: 2.4rem;
    padding: 0 0.4rem 0 2.2rem;
    display: flex;
    align-items: center;
    gap: 0.3rem;
    overflow-x: auto;
    scrollbar-width: none;
    border-radius: 999px;
    border: 1.5px solid var(--line);
    background: var(--paper);
    cursor: text;
    transition:
      border-color 0.15s ease,
      box-shadow 0.15s ease,
      background 0.15s ease;
  }
  .search__field::-webkit-scrollbar {
    display: none;
  }
  .search__field:focus-within {
    background: var(--card);
    border-color: var(--teal);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--teal) 20%, transparent);
  }
  .search__icon {
    position: absolute;
    left: 0.75rem;
    width: 1rem;
    height: 1rem;
    color: var(--muted);
    pointer-events: none;
  }
  .search__input {
    flex: 1 1 4rem;
    min-width: 4rem;
    height: 100%;
    padding: 0 0.2rem;
    border: 0;
    background: transparent;
    color: var(--ink);
    font-size: 0.95rem;
    font-family: inherit;
    -webkit-appearance: none;
    appearance: none;
  }
  .search__input::placeholder {
    color: var(--muted);
  }
  .search__input:focus {
    outline: none;
  }
  /* Hide the browser's native ✕ — we render our own, consistently styled. */
  .search__input::-webkit-search-cancel-button {
    -webkit-appearance: none;
  }
  .search__clear {
    flex: 0 0 auto;
    width: 1.6rem;
    height: 1.6rem;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 1.15rem;
    line-height: 1;
    color: var(--muted);
    background: transparent;
  }
  .search__clear:hover {
    background: var(--line);
    color: var(--ink);
  }
  .search__clear:active {
    transform: scale(0.9);
  }
  .token {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    max-width: 10rem;
    height: 1.75rem;
    padding: 0 0.45rem 0 0.5rem;
    border-radius: 999px;
    border: 1px solid var(--teal);
    background: color-mix(in srgb, var(--teal) 14%, var(--card));
    color: var(--teal-ink);
    font-size: 0.82rem;
    font-weight: 600;
    font-family: inherit;
  }
  .token:active {
    transform: scale(0.95);
  }
  .token__label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .token__x {
    font-size: 1rem;
    line-height: 1;
    opacity: 0.7;
  }
  .token :global(.token__mark),
  .chip :global(.chip__mark) {
    width: 1.1rem;
    height: 1.1rem;
    border-radius: 50%;
    flex: 0 0 auto;
  }

  /* Suggestion dropdown: holon, category + people chips, tappable at kiosk
     sizes. */
  .suggest {
    position: absolute;
    top: calc(100% + 0.45rem);
    left: 0;
    right: 0;
    /* The merged header's field is narrow; the chips still get room. */
    min-width: min(22rem, calc(100vw - 2.5rem));
    z-index: 40;
    background: var(--card);
    border: 1.5px solid var(--line);
    border-radius: 16px;
    box-shadow:
      var(--shadow-soft),
      0 12px 32px rgba(0, 0, 0, 0.14);
    padding: 0.55rem 0.7rem 0.7rem;
    max-height: min(46vh, 20rem);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .suggest__group {
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
    margin: 0.45rem 0.15rem 0.35rem;
  }
  .suggest__group:first-child {
    margin-top: 0.1rem;
  }
  .suggest__chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 0.38rem;
    padding: 0.34rem 0.75rem 0.34rem 0.5rem;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--paper);
    color: var(--ink);
    font-size: 0.88rem;
    font-weight: 600;
    font-family: inherit;
    transition:
      border-color 0.15s ease,
      background 0.15s ease;
  }
  .chip:active {
    transform: scale(0.95);
  }
  .chip.on {
    border-color: var(--teal);
    background: color-mix(in srgb, var(--teal) 14%, var(--card));
    color: var(--teal-ink);
  }
  .chip__dot {
    width: 0.62rem;
    height: 0.62rem;
    border-radius: 50%;
    background: var(--dot, var(--line));
    flex: 0 0 auto;
  }
  .chip__face {
    width: 1.2rem;
    height: 1.2rem;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--teal);
    color: var(--on-teal);
    font-size: 0.62rem;
    font-weight: 700;
    flex: 0 0 auto;
  }
  .account {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    padding: 0.35rem 0.75rem 0.35rem 0.4rem;
    border-radius: 999px;
    background: var(--paper);
    color: var(--ink-soft);
    max-width: 11rem;
  }
  .account.in {
    color: var(--teal-ink);
  }
  .account {
    position: relative;
  }
  /* Something waits for this key's answer (a federation request). */
  .account .badge {
    position: absolute;
    bottom: 0.15rem;
    left: 1.75rem;
    width: 0.7rem;
    height: 0.7rem;
    border-radius: 50%;
    background: var(--caution);
    border: 2px solid var(--paper);
  }
  /* Open tasks + events in your own holon: the red count on your face. */
  .account .alert {
    position: absolute;
    top: -0.3rem;
    left: 1.4rem;
    min-width: 1.15rem;
    height: 1.15rem;
    padding: 0 0.3rem;
    border-radius: 999px;
    display: grid;
    place-items: center;
    font-size: 0.68rem;
    font-weight: 800;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    background: var(--alert);
    color: var(--on-alert);
    border: 2px solid var(--paper);
    box-sizing: content-box;
    pointer-events: none;
  }
  .account:active {
    transform: scale(0.96);
  }
  .account img,
  .account .initial,
  .account .tg {
    width: 1.75rem;
    height: 1.75rem;
    border-radius: 50%;
    flex: 0 0 auto;
    display: grid;
    place-items: center;
    object-fit: cover;
    background: var(--teal);
    color: var(--on-teal);
    font-size: 0.9rem;
    font-weight: 700;
  }
  .account .who {
    font-size: 0.86rem;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .brand .logo {
    height: 32px;
    width: auto;
    max-width: 40vw;
    object-fit: contain;
    display: block;
  }
  /* The holon's mark, a touch taller than the wordmark's x-height, in the
     same ink; the two read as one title. */
  .brand :global(.mark) {
    font-size: 1.7rem;
    color: var(--teal-ink);
    margin-right: 0.55rem;
  }
  .brand .wordmark {
    display: inline-block;
    font-family: var(--font-logo);
    font-size: 1.55rem;
    font-weight: 500;
    letter-spacing: 0.05em;
    color: var(--teal-ink);
    line-height: 1;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 48vw;
  }
  .winclose {
    flex: 0 0 auto;
    width: 2.1rem;
    height: 2.1rem;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--muted);
    background: var(--paper);
    transition:
      color 0.15s ease,
      background 0.15s ease;
  }
  .winclose svg {
    width: 1rem;
    height: 1rem;
  }
  .winclose:hover {
    color: var(--ink);
    background: var(--line);
  }
  .winclose:active {
    transform: scale(0.9);
  }

  .clock {
    text-align: right;
    line-height: 1.1;
  }
  .clock .time {
    font-variant-numeric: tabular-nums;
    font-size: 1.05rem;
    color: var(--ink);
    font-weight: 600;
  }
  .clock .date {
    display: block;
    color: var(--muted);
    font-size: 0.78rem;
  }

  /* A phone held sideways: the row is wide enough for the title, but the
     clock would wrap into a tall column and push the board down. */
  @media (max-height: 560px) {
    .clock {
      display: none;
    }
  }

  /* Narrow portrait screens: strip the header down to search + account —
     the clock and the title go, so the search bar owns the row. */
  @media (max-width: 560px) {
    .account .who {
      display: none;
    }
    .clock {
      display: none;
    }
    /* The title goes; the holon's mark and a caretaker's custom logo (an
       image) stay — a mark is narrow enough to share the row. */
    .brand .wordmark {
      display: none;
    }
    /* The mark is the way to the name here (tap → `.nametip`), so it keeps
       a finger-sized target. */
    .brand {
      min-height: 2.7rem;
      min-width: 2.2rem;
      justify-content: center;
    }
    .brand :global(.mark) {
      margin-right: 0;
    }
    .nametip {
      left: 0;
    }
    .brand:not(:has(.logo)):not(:has(.mark)) {
      display: none;
    }
    .top {
      gap: 0.5rem;
    }
    .search {
      margin: 0;
      max-width: none;
    }
    .search__field {
      height: 2.7rem;
      padding-left: 2.3rem;
    }
    .search__input {
      font-size: 1.05rem;
    }
    .search__icon {
      width: 1.15rem;
      height: 1.15rem;
    }
  }

  /* A single row that shares the width while the tabs fit and scrolls
     sideways (scrollbar hidden, finger or wheel) once they don't; `.compact`
     is the script's verdict that the names no longer fit — the glyphs carry
     the row alone (which is also the phone layout). */
  .strip {
    position: relative; /* anchors the "+" menu below the strip */
  }
  .tabs {
    display: flex;
    flex-direction: row;
    align-items: stretch;
    gap: 0.4rem;
    margin-top: 0.35rem;
    padding-top: 0.45rem; /* room for the ✕ badges and the lifted tab */
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    overscroll-behavior-x: contain;
  }
  .tabs::-webkit-scrollbar {
    display: none;
  }
  .tabs.compact .tab .label {
    display: none;
  }
  .tabs.compact .tab .glyph {
    font-size: 1.25rem;
  }
  /* Icon sits inline with the label so the tab strip is a single thin row. */
  .tab {
    position: relative;
    flex: 1 0 auto;
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    padding: 0.4rem 0.6rem 0.5rem;
    min-height: 2.2rem;
    border-radius: 12px 12px 0 0;
    color: var(--muted);
    white-space: nowrap;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    transition:
      color 0.25s ease,
      background 0.25s ease;
  }
  /* Lifted by a hold or a drag: it rides above its neighbours, which jump
     straight into the slots it leaves and takes (no reorder animation). */
  .tab.lifted {
    z-index: 2;
    color: var(--teal-ink);
    background: var(--card);
    transform: scale(1.06);
    box-shadow: 0 8px 20px rgba(0, 0, 0, 0.16);
    cursor: grabbing;
  }
  /* Edit mode: every tab wears a ✕ at its corner (DockView's edit mode, in
     miniature). */
  .xbtn {
    position: absolute;
    top: -0.35rem;
    left: -0.25rem;
    width: 1.35rem;
    height: 1.35rem;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--ink);
    color: var(--paper);
    font-size: 1rem;
    line-height: 1;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.25);
    z-index: 3;
  }
  .xbtn:active {
    transform: scale(0.88);
  }
  .tabs.editing .tab:not(.active) {
    color: var(--ink-soft);
  }
  /* The "+" rides the right edge over the scrolling tabs. */
  .add {
    position: sticky;
    right: 0;
    flex: 0 0 auto;
    align-self: center;
    width: 2rem;
    height: 2rem;
    margin-left: 0.2rem;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 1.35rem;
    line-height: 1;
    color: var(--muted);
    background: var(--paper);
    box-shadow: -8px 0 10px -6px var(--paper);
    z-index: 3;
    transition:
      color 0.15s ease,
      background 0.15s ease;
  }
  .add:hover,
  .add.open {
    color: var(--teal-ink);
    background: var(--card);
  }
  .add:active {
    transform: scale(0.9);
  }
  /* First-visit callout: a bubble under the "+", its beak pointing up at it. */
  .addtip {
    position: absolute;
    top: calc(100% + 0.6rem);
    right: 0;
    z-index: 40;
    max-width: min(18rem, calc(100vw - 2rem));
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.6rem 0.85rem;
    border-radius: 14px;
    background: var(--teal-deep);
    color: var(--on-teal);
    font-size: 0.92rem;
    font-weight: 600;
    line-height: 1.3;
    box-shadow:
      var(--shadow-soft),
      0 12px 32px rgba(0, 0, 0, 0.18);
    animation: kiosk-rise 0.35s ease both;
    pointer-events: none;
  }
  .addtip::before {
    content: "";
    position: absolute;
    top: -0.45rem;
    right: 0.7rem;
    width: 0.9rem;
    height: 0.9rem;
    background: inherit;
    transform: rotate(45deg);
    border-radius: 2px;
  }
  .addtip__plus {
    flex: 0 0 auto;
    width: 1.6rem;
    height: 1.6rem;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: rgba(255, 255, 255, 0.22);
    font-size: 1.25rem;
    line-height: 1;
    font-weight: 700;
    animation: addtip-pulse 1.6s ease-in-out infinite;
  }
  @keyframes addtip-pulse {
    0%,
    100% {
      transform: scale(1);
    }
    50% {
      transform: scale(1.15);
    }
  }
  .addmenu {
    position: absolute;
    top: calc(100% + 0.35rem);
    right: 0;
    z-index: 40;
    min-width: 12rem;
    background: var(--card);
    border: 1.5px solid var(--line);
    border-radius: 16px;
    box-shadow:
      var(--shadow-soft),
      0 12px 32px rgba(0, 0, 0, 0.14);
    padding: 0.45rem;
  }
  .addmenu__title {
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
    margin: 0.3rem 0.5rem 0.4rem;
  }
  .addmenu__item {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.55rem 0.7rem;
    border-radius: 10px;
    color: var(--ink);
    font-size: 0.95rem;
    font-weight: 600;
    font-family: inherit;
    text-align: left;
    background: transparent;
  }
  .addmenu__item .glyph {
    font-size: 1.1rem;
    width: 1.4rem;
    display: inline-flex;
    justify-content: center;
  }
  .addmenu__item:hover {
    background: var(--paper);
  }
  .addmenu__item:active {
    transform: scale(0.98);
  }
  .tab .glyph {
    font-size: 1.05rem;
    line-height: 1;
    display: inline-flex;
  }
  .tab .label {
    font-size: 0.9rem;
    font-weight: 600;
    letter-spacing: 0.01em;
  }
  .tab.active {
    color: var(--teal-ink);
    background: var(--card);
    box-shadow: var(--shadow-soft);
  }
  /* Pinned: a steady accent + the pin glyph, no rotation rail. */
  .tab.pinned {
    color: var(--teal-ink);
  }
  /* Tappable pin on the active tab: muted while unpinned (an invitation),
     accent once the kiosk is parked here. */
  .pinbtn {
    flex: 0 0 auto;
    display: grid;
    place-items: center;
    width: 1.6rem;
    height: 1.6rem;
    margin-left: 0.05rem;
    border-radius: 50%;
    color: var(--muted);
    opacity: 0.55;
    transition:
      color 0.15s ease,
      opacity 0.15s ease,
      transform 0.1s ease;
  }
  .pinbtn svg {
    width: 0.9rem;
    height: 0.9rem;
  }
  .pinbtn.on {
    color: var(--teal-ink);
    opacity: 1;
  }
  .pinbtn:active {
    transform: scale(0.88);
  }

  .rail {
    position: absolute;
    left: 12%;
    right: 12%;
    bottom: 0.28rem;
    height: 3px;
    border-radius: 3px;
    background: var(--line);
    overflow: hidden;
  }
  .fill {
    display: block;
    height: 100%;
    width: 100%;
    transform-origin: left center;
    background: var(--teal);
    transition: transform 0.25s linear;
  }
  .fill.paused {
    background: var(--note-coral);
    transition: none;
  }

  /* Wide screens: the header is one row. Two rows of chrome (brand + search
     + account above, the tabs beneath) spend a fifth of a desktop's height
     before the board starts, and the top row is mostly empty space between
     its three groups. So from a laptop up the strip slides into that space:
     brand | tabs … | search | account · clock · ✕, browser-style. The tabs
     size to their names and sit next to the brand; the search and the
     account group keep the right edge. `.top` becomes a transparent wrapper
     so its three groups and the strip share the one flex row, ordered by
     `order`. The script (`fit`) sets `.merged` only while the names fit in
     the room the row leaves them; otherwise the strip keeps its own row at
     full width, tightened a little, below. */
  @media (min-width: 1280px) {
    .bar {
      padding-top: 0.45rem;
    }
    .tabs {
      margin-top: 0.2rem;
      padding-top: 0.4rem;
    }
    .tab {
      padding: 0.3rem 0.6rem 0.4rem;
      min-height: 2rem;
    }
  }
  .bar.merged {
    display: flex;
    align-items: center;
    gap: 0.8rem;
    padding-top: 0.4rem;
  }
  .bar.merged .top {
    display: contents;
  }
  .bar.merged .brand {
    order: 0;
    flex: 0 0 auto;
    min-height: 0;
  }
  .bar.merged .brand .wordmark {
    max-width: 14rem;
  }
  .bar.merged .strip {
    order: 1;
    flex: 0 1 auto;
    min-width: 0;
    /* Sits on the bar's bottom edge, so the active tab still opens into the
       surface below. */
    align-self: flex-end;
  }
  .bar.merged .tabs {
    margin-top: 0;
  }
  .bar.merged .tab {
    flex: 0 0 auto;
    padding: 0.35rem 0.9rem 0.45rem;
  }
  .bar.merged .search {
    order: 2;
    flex: 0 0 auto;
    width: clamp(11rem, 16vw, 20rem);
    margin: 0 0 0 auto;
  }
  .bar.merged .right {
    order: 3;
    flex: 0 0 auto;
  }
</style>
