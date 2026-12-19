<script lang="ts">
	import { onMount, createEventDispatcher } from 'svelte';
	import { fade, fly } from 'svelte/transition';
	import { telegramStore } from '$lib/stores/telegram';
	import { authStore } from '$lib/stores/auth';
	import { nostrStore } from '$lib/stores/nostr';
	import { isPlaceholderName } from '@holons/core/identity';
	import type { ProviderLogin } from '$lib/auth/types';
	import type { AuthIdentity } from '@holons/core/auth';
	import MyHolonsIcon from '../dashboard/sidebar/icons/MyHolonsIcon.svelte';
	import LoginCard from './auth/LoginCard.svelte';
	import { finishHolonsId } from '$lib/auth/holonsId';

	// Props
	export let skipLoading = false; // Skip loading animation (for modal usage)
	export let isModal = false; // Display as modal overlay instead of full-screen

	const dispatch = createEventDispatcher();

	// Loading (restoring a session) or the sign-in card. Every session is a
	// key on this device: Holons ID hands one over, or a passkey or the
	// person's own key is it.
	type View = 'loading' | 'welcome';
	let view: View = skipLoading ? 'welcome' : 'loading';

	let error = '';

	onMount(async () => {
		// In modal mode (skipLoading), skip auto-login logic and just show welcome.
		if (skipLoading) {
			view = 'welcome';
			return;
		}
		// Opened inside Telegram: say so to the rest of the app (no sign-in).
		void telegramStore.init();

		// Splash mounts before the layout's own nostrStore.init() (children
		// mount first), so hydrate the cached key here — init is idempotent.
		await nostrStore.init();

		// Back from Holons ID: the key it handed over signs in like any key.
		try {
			const back = await finishHolonsId();
			if (back) {
				await authStore.completeLogin(back);
				handleKeyIdentity(back.identity);
				return;
			}
		} catch (e) {
			error = (e as Error)?.message || 'Sign-in failed.';
			view = 'welcome';
			return;
		}

		// Show the welcome screen after an explicit logout instead of re-logging in.
		if (sessionStorage.getItem('just_logged_out') === 'true') {
			sessionStorage.removeItem('just_logged_out');
			view = 'welcome';
			return;
		}

		// A key kept on this device signs back in without the network.
		const local = authStore.restore();
		if (local) {
			handleKeyIdentity(local);
			return;
		}
		view = 'welcome';
	});

	// The holon id IS the pubkey.
	function handleKeyIdentity(identity: AuthIdentity) {
		// A personal holon is named only after a real name: a shortened npub,
		// an email address or a passkey is a stand-in, and "npub1…'s Holon"
		// would be written as the holon's name. Unnamed, the person's key is
		// named by their profile wherever it shows.
		const who =
			identity.label &&
			identity.provider !== 'passkey' &&
			!identity.label.includes('@') &&
			!isPlaceholderName(identity.label, identity.pubkey)
				? identity.label
				: '';
		dispatch('authenticated', {
			publicKey: identity.pubkey,
			...(who ? { holonName: `${who}'s Holon` } : {}),
			mode: identity.provider
		});
	}

	async function onProviderLogin(e: CustomEvent<ProviderLogin>) {
		error = '';
		await authStore.completeLogin(e.detail);
		handleKeyIdentity(e.detail.identity);
	}

	function handleBackdropClick(event: MouseEvent) {
		if (isModal && event.target === event.currentTarget) {
			dispatch('close');
		}
	}

	function handleKeydown(event: KeyboardEvent) {
		if (isModal && event.key === 'Escape') {
			dispatch('close');
		}
	}
</script>

<svelte:window on:keydown={handleKeydown} />

{#if view === 'loading'}
	<!-- Loading View -->
	<div class="splash-container" transition:fade={{ duration: 300 }}>
		<div class="logo-container" in:fly={{ y: 30, duration: 500, delay: 100 }}>
			<div class="logo-icon">
				<MyHolonsIcon />
			</div>
		</div>
		<div class="bottom-branding" in:fade={{ delay: 400 }}>
			<p>powered by HoloSphere</p>
		</div>
	</div>

{:else if view === 'welcome'}
	<!-- Welcome View -->
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="splash-container"
		class:splash-container--modal={isModal}
		transition:fade={{ duration: 300 }}
		on:click={handleBackdropClick}
	>
		<div class="card-slot">
			<LoginCard on:login={onProviderLogin} />
			{#if error}
				<p class="error-message" transition:fade>{error}</p>
			{/if}
		</div>

		<div class="bottom-branding">
			<p>powered by HoloSphere</p>
		</div>
	</div>
{/if}

<style>
	.splash-container {
		position: fixed;
		inset: 0;
		background: var(--color-bg-primary);
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		z-index: 9999;
		padding: 1rem;
	}

	.splash-container--modal {
		background: rgba(0, 0, 0, 0.7);
		z-index: 100;
	}

	.splash-container--modal .bottom-branding {
		display: none;
	}

	.logo-container {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
	}

	.logo-icon {
		width: 300px;
		height: 300px;
		filter:
			drop-shadow(0 0 40px var(--color-accent))
			drop-shadow(0 0 110px color-mix(in srgb, var(--color-accent) 95%, transparent))
			drop-shadow(0 0 240px color-mix(in srgb, var(--color-accent) 80%, transparent));
		animation: pulse-glow 2.4s ease-in-out infinite;
	}

	@keyframes pulse-glow {
		0%, 100% {
			filter:
				drop-shadow(0 0 40px var(--color-accent))
				drop-shadow(0 0 110px color-mix(in srgb, var(--color-accent) 95%, transparent))
				drop-shadow(0 0 240px color-mix(in srgb, var(--color-accent) 80%, transparent));
		}
		50% {
			filter:
				drop-shadow(0 0 70px var(--color-accent))
				drop-shadow(0 0 170px color-mix(in srgb, var(--color-accent) 100%, transparent))
				drop-shadow(0 0 340px color-mix(in srgb, var(--color-accent) 90%, transparent));
		}
	}

	.card-slot {
		width: 100%;
		display: flex;
		flex-direction: column;
		align-items: center;
	}

	.error-message {
		color: #f87171;
		font-size: 0.85rem;
		margin-top: 0.75rem;
	}

	.bottom-branding {
		position: absolute;
		bottom: 2rem;
		color: var(--color-text-muted);
		font-size: 0.875rem;
		font-weight: 400;
		letter-spacing: 0.05em;
	}

	.bottom-branding p {
		margin: 0;
	}
</style>
