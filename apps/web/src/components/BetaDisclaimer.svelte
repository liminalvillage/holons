<script lang="ts">
	import { browser } from '$app/environment';
	import { onMount } from 'svelte';

	// Early-access notice for the Business edition. Once the user clicks
	// "Got it" we don't show it again on this device (new devices / cleared
	// storage see it again).
	const STORAGE_KEY = 'holons.earlyAccessNoticeDismissed';

	let dismissed = true; // start hidden so SSR / pre-mount doesn't flash the banner

	onMount(() => {
		if (!browser) return;
		try {
			dismissed = localStorage.getItem(STORAGE_KEY) === '1';
		} catch {
			dismissed = false;
		}
	});

	function dismiss() {
		dismissed = true;
		try {
			localStorage.setItem(STORAGE_KEY, '1');
		} catch {}
	}
</script>

{#if !dismissed}
	<div class="beta-disclaimer" role="status">
		<span class="beta-disclaimer__badge">EARLY ACCESS</span>
		<p class="beta-disclaimer__text">
			Holons Business is an early-access pilot: features may still change.
			Your organization's records are encrypted by default.
		</p>
		<button type="button" class="beta-disclaimer__dismiss" on:click={dismiss}>
			Got it
		</button>
	</div>
{/if}

<style>
	/* A quiet notice in the app's own palette, not a warning stripe: it is
	   information, and it should not out-shout the page under it. */
	.beta-disclaimer {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding: 0.5rem 1rem;
		background: var(--color-accent-subtle);
		color: var(--color-text-secondary);
		font-size: 0.8125rem;
		line-height: 1.3;
		border-bottom: 1px solid var(--color-border);
	}

	.beta-disclaimer__badge {
		flex-shrink: 0;
		padding: 0.125rem 0.5rem;
		background: var(--color-accent-subtle);
		color: var(--color-accent-light);
		border: 1px solid var(--color-accent);
		border-radius: 9999px;
		font-size: 0.6875rem;
		font-weight: 700;
		letter-spacing: 0.05em;
	}

	.beta-disclaimer__text {
		flex: 1;
		margin: 0;
	}

	.beta-disclaimer__dismiss {
		flex-shrink: 0;
		padding: 0.25rem 0.75rem;
		background: transparent;
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-light);
		border-radius: 0.375rem;
		font-size: 0.75rem;
		font-weight: 600;
		cursor: pointer;
		transition: background 0.15s ease, border-color 0.15s ease;
	}

	.beta-disclaimer__dismiss:hover {
		background: var(--color-bg-tertiary);
		border-color: var(--color-accent);
	}

	@media (max-width: 640px) {
		.beta-disclaimer {
			flex-wrap: wrap;
			padding: 0.5rem 0.75rem;
			gap: 0.5rem;
		}

		.beta-disclaimer__text {
			font-size: 0.75rem;
			line-height: 1.25;
			flex-basis: 100%;
			order: 3;
		}

		.beta-disclaimer__badge {
			order: 1;
		}

		.beta-disclaimer__dismiss {
			order: 2;
			margin-left: auto;
		}
	}
</style>
