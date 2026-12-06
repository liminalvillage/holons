<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import { ID } from './store';
	import { data } from './sidebar/data';
	import { navItems, vocab } from '../lib/stores/edition';
	import { groupNav, splitNav } from '../lib/home/modules';

	// Edition-gated, vocabulary-localized nav (feature registry in @holons/core/edition).
	const nav = navItems(data);

	// Get current holon ID
	$: currentHolonId = $ID;

	// Get current path to highlight active item
	$: currentPath = $page.url.pathname;

	// Check if a nav item is active
	function isActive(link: string): boolean {
		if (!currentHolonId) return false;
		const fullPath = `/${currentHolonId}${link}`;
		return currentPath === fullPath || currentPath.startsWith(fullPath + '/');
	}

	// Navigate to a page
	function navigateTo(link: string) {
		if (currentHolonId) {
			goto(`/${currentHolonId}${link}`);
		}
	}

	// Handle keyboard navigation
	function handleKeydown(event: KeyboardEvent, link: string) {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			navigateTo(link);
		}
	}

	// A handful of everyday tabs stay in the bar; every other module sits in
	// one grouped "More" menu (same groups as the Home page), so the bar never
	// overflows into a cut-off strip of twenty icons.
	$: split = splitNav($nav);
	$: moreGroups = groupNav(split.more);
	$: moreActive = split.more.find((item) => isActive(item.link));
	$: homeActive =
		!!currentHolonId &&
		(currentPath === `/${currentHolonId}` || currentPath === `/${currentHolonId}/dashboard`);

	let moreOpen = false;
	let moreEl: HTMLDivElement | undefined;

	function toggleMore() {
		moreOpen = !moreOpen;
	}

	function closeMore() {
		moreOpen = false;
	}

	function onWindowPointer(event: PointerEvent) {
		if (moreOpen && moreEl && !moreEl.contains(event.target as Node)) closeMore();
	}

	function onWindowKey(event: KeyboardEvent) {
		if (moreOpen && event.key === 'Escape') closeMore();
	}

	// Any navigation closes the menu.
	$: currentPath, closeMore();

	// The tab strip scrolls horizontally when the lenses don't fit (always, on a
	// phone). Without an affordance it just looks like the page is cut off at the
	// edge, so fade whichever side still has tabs beyond it.
	let listEl: HTMLDivElement | undefined;
	let atStart = true;
	let atEnd = true;

	function updateEdges() {
		if (!listEl) return;
		const max = listEl.scrollWidth - listEl.clientWidth;
		atStart = listEl.scrollLeft <= 1;
		// `max <= 1` → nothing to scroll: both fades stay off.
		atEnd = listEl.scrollLeft >= max - 1;
	}

	onMount(() => {
		updateEdges();
		// The strip's own box changes with the window; its *content* width changes
		// when the labels drop out at the mobile breakpoint, which the reactive
		// statement below picks up.
		const ro = new ResizeObserver(updateEdges);
		if (listEl) ro.observe(listEl);
		return () => ro.disconnect();
	});

	// Re-measure after a navigation (active tab styling can change widths) and
	// once the holon id arrives (tabs go from disabled to live).
	$: if (listEl && (currentPath || currentHolonId)) tick().then(updateEdges);
</script>

<svelte:window on:pointerdown={onWindowPointer} on:keydown={onWindowKey} />

<nav
	class="tabs"
	class:tabs--fade-start={!atStart}
	class:tabs--fade-end={!atEnd}
	aria-label="Main navigation"
>
	<div class="tabs__list" bind:this={listEl} on:scroll={updateEdges}>
		<a
			class="tab"
			class:tab--active={homeActive}
			href={currentHolonId ? `/${currentHolonId}` : '/'}
			aria-current={homeActive ? 'page' : undefined}
			title="Home"
		>
			<span class="tab__icon">
				<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					<path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M10 21v-6h4v6" />
				</svg>
			</span>
			<span class="tab__label">Home</span>
		</a>
		{#each split.primary as item (item.link)}
			<button
				class="tab"
				class:tab--active={isActive(item.link)}
				on:click={() => navigateTo(item.link)}
				on:keydown={(e) => handleKeydown(e, item.link)}
				title={item.title}
				disabled={!currentHolonId}
				aria-current={isActive(item.link) ? 'page' : undefined}
			>
				<span class="tab__icon">
					<svelte:component this={item.icon} />
				</span>
				<span class="tab__label">{item.title}</span>
			</button>
		{/each}
	</div>

	{#if split.more.length}
		<div class="more" bind:this={moreEl}>
			<button
				class="tab more__toggle"
				class:tab--active={!!moreActive}
				on:click={toggleMore}
				disabled={!currentHolonId}
				aria-haspopup="true"
				aria-expanded={moreOpen}
				aria-controls="more-menu"
			>
				{#if moreActive}
					<span class="tab__icon"><svelte:component this={moreActive.icon} /></span>
					<span class="tab__label">{moreActive.title}</span>
				{:else}
					<span class="tab__label tab__label--always">More</span>
				{/if}
				<svg class="more__chevron" class:more__chevron--open={moreOpen} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
					<path d="m6 9 6 6 6-6" />
				</svg>
			</button>
			{#if moreOpen}
				<div class="more__menu" id="more-menu">
					{#each moreGroups as group (group.id)}
						<div class="more__group">
							<p class="more__heading">{group.title}</p>
							{#each group.items as item (item.link)}
								<a
									class="more__item"
									class:more__item--active={isActive(item.link)}
									href={`/${currentHolonId}${item.link}`}
									aria-current={isActive(item.link) ? 'page' : undefined}
								>
									<span class="more__icon"><svelte:component this={item.icon} /></span>
									<span class="more__text">
										<span class="more__title">{item.title}</span>
										{#if item.blurb}<span class="more__blurb">{$vocab(item.blurb)}</span>{/if}
									</span>
								</a>
							{/each}
						</div>
					{/each}
				</div>
			{/if}
		</div>
	{/if}
</nav>

<style>
	.tabs {
		display: flex;
		align-items: stretch;
		flex: 1;
		min-width: 0;
		height: 100%;
		position: relative;
	}

	/* Scroll affordance: a short wash of the topbar's own background over
	   whichever end still has tabs past it. Purely decorative — never eats a
	   tap meant for the tab underneath. */
	.tabs::before,
	.tabs::after {
		content: '';
		position: absolute;
		top: 0;
		bottom: 0;
		width: 1.5rem;
		pointer-events: none;
		opacity: 0;
		transition: opacity 150ms ease;
		z-index: 1;
	}

	.tabs::before {
		left: 0;
		background: linear-gradient(
			to right,
			var(--color-bg-secondary) 15%,
			transparent
		);
	}

	.tabs::after {
		right: 0;
		background: linear-gradient(
			to left,
			var(--color-bg-secondary) 15%,
			transparent
		);
	}

	.tabs--fade-start::before,
	.tabs--fade-end::after {
		opacity: 1;
	}

	@media (prefers-reduced-motion: reduce) {
		.more__chevron,
		.tabs::before,
		.tabs::after {
			transition: none;
		}
	}

	.tabs__list {
		display: flex;
		align-items: stretch;
		gap: 0;
		overflow-x: auto;
		scrollbar-width: none;
		-ms-overflow-style: none;
		-webkit-overflow-scrolling: touch;
	}

	.tabs__list::-webkit-scrollbar {
		display: none;
	}

	.tab {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--spacing-2, 0.5rem);
		padding: 0 var(--spacing-4, 1rem);
		background: transparent;
		border: none;
		border-bottom: 2px solid transparent;
		color: var(--color-text-muted, var(--color-text-muted));
		font-size: var(--font-size-sm, 0.875rem);
		font-weight: var(--font-weight-medium, 500);
		white-space: nowrap;
		cursor: pointer;
		transition: color 150ms ease, border-color 150ms ease, background-color 150ms ease;
		flex-shrink: 0;
		position: relative;
	}

	.tab:hover:not(:disabled) {
		color: var(--color-text-secondary, var(--color-text-secondary));
		background: var(--color-bg-tertiary, var(--color-bg-tertiary));
	}

	.tab:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}

	.tab--active {
		color: var(--color-text-primary, #ffffff);
		border-bottom-color: var(--color-accent, var(--color-accent));
		background: var(--color-bg-tertiary, var(--color-bg-tertiary));
	}

	.tab--active:hover:not(:disabled) {
		color: var(--color-text-primary, #ffffff);
		border-bottom-color: var(--color-accent-light, var(--color-accent-light));
	}

	.tab__icon {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 16px;
		height: 16px;
		flex-shrink: 0;
	}

	.tab__icon :global(svg) {
		width: 100%;
		height: 100%;
	}

	.tab__label {
		overflow: hidden;
		text-overflow: ellipsis;
	}

	a.tab {
		text-decoration: none;
	}

	/* The nav icons are Font Awesome glyphs carrying their own gray class and
	   text-xl size; let them follow the tab's colour and the 16px box. */
	.tab__icon :global(i),
	.more__icon :global(i) {
		color: inherit !important;
		font-size: 0.9375rem !important;
		line-height: 1;
	}

	.tab:focus-visible,
	.more__item:focus-visible {
		outline: 2px solid var(--color-accent-light);
		outline-offset: -2px;
	}

	.more {
		position: relative;
		display: flex;
		align-items: stretch;
		flex-shrink: 0;
	}

	.more__chevron {
		width: 14px;
		height: 14px;
		margin-left: -0.125rem;
		transition: transform 150ms ease;
	}

	.more__chevron--open {
		transform: rotate(180deg);
	}

	.more__menu {
		position: absolute;
		top: calc(100% + 4px);
		right: 0;
		z-index: 60;
		width: min(36rem, calc(100vw - 1rem));
		max-height: calc(100vh - 5rem);
		overflow-y: auto;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
		gap: 0.25rem 0.75rem;
		padding: 0.75rem;
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border-light);
		border-radius: var(--radius-xl, 0.75rem);
		box-shadow: var(--shadow-xl, 0 20px 25px -5px rgba(0, 0, 0, 0.5));
	}

	/* Phone: the menu spans the screen under the bar instead of hanging off
	   the More button (which sits mid-bar and would push it off the left edge). */
	@media (max-width: 640px) {
		.more__menu {
			position: fixed;
			top: 48px;
			left: 0.5rem;
			right: 0.5rem;
			width: auto;
			max-height: calc(100vh - 4rem);
			grid-template-columns: 1fr;
		}
	}

	.more__heading {
		margin: 0.25rem 0.5rem 0.375rem;
		font-size: 0.6875rem;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: var(--color-text-muted);
	}

	.more__item {
		display: flex;
		align-items: flex-start;
		gap: 0.625rem;
		padding: 0.5rem;
		border-radius: var(--radius-lg, 0.5rem);
		color: var(--color-text-secondary);
		text-decoration: none;
	}

	.more__item:hover {
		background: var(--color-bg-tertiary);
		color: var(--color-text-primary);
	}

	.more__item--active {
		background: var(--color-accent-subtle);
		color: var(--color-text-primary);
	}

	.more__icon {
		display: grid;
		place-items: center;
		width: 1.75rem;
		height: 1.75rem;
		flex-shrink: 0;
		border-radius: var(--radius-md, 0.375rem);
		background: var(--color-bg-tertiary);
		color: var(--color-accent-light);
	}

	.more__text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.more__title {
		font-size: 0.875rem;
		font-weight: 600;
	}

	.more__blurb {
		font-size: 0.75rem;
		line-height: 1.35;
		color: var(--color-text-muted);
	}

	/* Mobile: Compact tabs with icons only */
	@media (max-width: 640px) {
		.tab {
			padding: 0 var(--spacing-3, 0.75rem);
		}

		.tab__label {
			display: none;
		}

		.tab__label--always {
			display: inline;
		}

		.tab__icon {
			width: 18px;
			height: 18px;
		}
	}

	/* Tablet: Slightly more compact */
	@media (min-width: 641px) and (max-width: 1024px) {
		.tab {
			padding: 0 var(--spacing-3, 0.75rem);
		}

		.tab__label {
			font-size: var(--font-size-xs, 0.75rem);
		}
	}

	/* Large screens: More spacious tabs */
	@media (min-width: 1280px) {
		.tab {
			padding: 0 var(--spacing-5, 1.25rem);
		}
	}
</style>
