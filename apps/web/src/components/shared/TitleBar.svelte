<script lang="ts">
	// The one page header every dashboard page uses: a small link back to the
	// space's Home, the page title, one line on what the page is for, and the
	// page's actions on the right. Older pages had a thin breadcrumb strip and
	// newer boards their own big heading; both now render this.
	import { words } from '$lib/vocabulary';
	import { createEventDispatcher, type ComponentType } from 'svelte';
	import { ArrowLeft, Globe, Eye } from 'svelte-feathers';
	import { page } from '$app/stores';
	import ToggleChip from './ToggleChip.svelte';
	import { showFederated, showHolograms } from '$lib/stores/lensFilters';
	import { ID } from '../../dashboard/store';
	import { nameMap, resolveName, resolvedName } from '$lib/stores/nameResolver';
	import { vocab } from '$lib/stores/edition';
	import { moduleMeta } from '$lib/home/modules';

	export let title: string = '';
	/** The space's display name; resolved from the id when left out. */
	export let holonName: string = '';
	/** The space's id; defaults to the one in the URL. */
	export let holonId: string | null | undefined = '';
	/** One line under the title; defaults to the module's own description. */
	export let description: string | null = null;
	export let showBack: boolean = false;
	export let compact: boolean = false;
	/** Accepted for older call sites; the header no longer draws an icon. */
	export let icon: ComponentType | null = null;
	$: void icon;
	/** Lens views opt in to render the global federation/hologram toggles. */
	export let showLensFilters: boolean = false;

	const dispatch = createEventDispatcher();

	function handleBack() {
		dispatch('back');
		if (typeof window !== 'undefined') window.history.back();
	}

	$: space = holonId || $page.params.id || $ID || '';
	$: if (space && !holonName) resolveName(space);
	// Some callers pass a stand-in ('Loading...', the page's own title) while the
	// name resolves; read it from the resolver instead.
	$: given = holonName && holonName !== 'Loading...' && holonName !== title ? holonName : '';
	$: spaceName = given || (space ? resolvedName(space, $nameMap) : '');
	$: segment = $page.url.pathname.split('/').filter(Boolean)[1] ?? '';
	$: blurb = description ?? (segment ? $vocab(moduleMeta('/' + segment).blurb) : '');
</script>

<header class="page-header" class:page-header--compact={compact}>
	<div class="page-header__main">
		{#if showBack}
			<button class="page-header__back" on:click={handleBack} aria-label="Go back">
				<ArrowLeft size="18" />
			</button>
		{/if}
		<div class="page-header__titles">
			{#if spaceName && space}
				<a class="page-header__space" href={`/${space}`} title={`${spaceName} (${space})`}>{spaceName}</a>
			{/if}
			{#if title}
				<h1 class="page-header__title">{$vocab(title)}</h1>
			{/if}
			{#if blurb}
				<p class="page-header__sub">{blurb}</p>
			{/if}
		</div>
	</div>

	<div class="page-header__actions">
		{#if showLensFilters}
			<ToggleChip
				checked={$showHolograms}
				label="Holograms"
				icon={Eye}
				tooltip="Holograms: show items this {words.holon} references from elsewhere (shared copies projected in), not just items created here. On by default."
				on:change={(e) => showHolograms.set(e.detail)}
			/>
			<ToggleChip
				checked={$showFederated}
				label="Federated"
				icon={Globe}
				tooltip="Federated: also pull in items from the {words.holons} this one is federated with. Off by default — turn on to see the wider network's data alongside your own."
				on:change={(e) => showFederated.set(e.detail)}
			/>
		{/if}
		<slot name="actions" />
	</div>
</header>

<style>
	.page-header {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		justify-content: space-between;
		gap: 0.75rem 1rem;
		padding: 0.25rem 0.25rem 1rem;
		flex-shrink: 0;
	}

	.page-header__main {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		min-width: 0;
		flex: 1 1 20rem;
	}

	.page-header__titles {
		min-width: 0;
	}

	.page-header__back {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 2rem;
		height: 2rem;
		margin-top: 1.1rem;
		border-radius: var(--radius-md, 0.375rem);
		background: transparent;
		border: none;
		color: var(--color-text-secondary);
		cursor: pointer;
	}

	.page-header__back:hover {
		background: var(--color-bg-tertiary);
		color: var(--color-text-primary);
	}

	.page-header__space {
		display: inline-block;
		max-width: 100%;
		margin-bottom: 0.125rem;
		font-size: 0.75rem;
		font-weight: 600;
		letter-spacing: 0.02em;
		color: var(--color-accent-light);
		text-decoration: none;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		vertical-align: bottom;
	}

	.page-header__space:hover {
		text-decoration: underline;
		text-underline-offset: 3px;
	}

	.page-header__space:focus-visible,
	.page-header__back:focus-visible {
		outline: 2px solid var(--color-accent-light);
		outline-offset: 2px;
		border-radius: var(--radius-sm, 0.25rem);
	}

	.page-header__title {
		margin: 0;
		font-size: 1.45rem;
		font-weight: 600;
		line-height: 1.25;
		color: var(--color-text-primary);
	}

	.page-header__sub {
		margin: 0.15rem 0 0;
		font-size: 0.875rem;
		line-height: 1.45;
		color: var(--color-text-secondary);
		opacity: 0.8;
	}

	.page-header--compact .page-header__title {
		font-size: 1.15rem;
	}

	.page-header__actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		margin-left: auto;
	}

	.page-header__actions :global(.toggle-chip) {
		padding: 0.25rem 0.5rem;
		gap: 0.3rem;
	}

	@media (max-width: 640px) {
		.page-header {
			padding-bottom: 0.75rem;
		}

		.page-header__title {
			font-size: 1.25rem;
		}

		/* Chips keep their icon + dot; the full text is in the tooltip. */
		.page-header__actions :global(.toggle-chip__label) {
			display: none;
		}
	}
</style>
