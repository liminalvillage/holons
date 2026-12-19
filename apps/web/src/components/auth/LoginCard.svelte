<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors -->
<script lang="ts">
	import { isNative } from '$lib/native/api';
	import { words } from '$lib/vocabulary';
	// The sign-in card. Holons ID comes first (email, Google, Telegram,
	// WhatsApp: the person's key comes back to this device); then the person's
	// own Nostr key and a passkey. Every option ends in a `login` event carrying
	// a ProviderLogin (a usable Nostr key), except Holons ID, which leaves the
	// page and comes back to Splash. Which key options show is the server's
	// call (/api/auth/config).
	import { createEventDispatcher, onMount } from 'svelte';
	import { fade, fly } from 'svelte/transition';
	import MyHolonsIcon from '../../dashboard/sidebar/icons/MyHolonsIcon.svelte';
	import ProviderTile from './ProviderTile.svelte';
	import NostrKeySheet from './NostrKeySheet.svelte';
	import { isPasskeySupported, signInWithPasskey } from '$lib/auth/passkey';
	import { holonsIdAvailable, startHolonsId } from '$lib/auth/holonsId';
	import { AuthUiError, type ProviderLogin } from '$lib/auth/types';
	import { authConfigLoaded, loadAuthConfig, methodOffered } from '$lib/stores/authConfig';
	import type { LoginMethod } from '@holons/core/auth';

	const dispatch = createEventDispatcher<{ login: ProviderLogin }>();

	type Busy = null | 'passkey' | 'holons-id';
	let busy: Busy = null;
	let error = '';
	let errorSoft = false;
	let sheet: 'none' | 'nostr' = 'none';
	let offerCreatePasskey = false;

	let passkeyOk = false;
	let holonsId = false;
	onMount(() => {
		holonsId = holonsIdAvailable();
		passkeyOk = isPasskeySupported();
		void loadAuthConfig();
	});

	// No passkeys in the app: see the note in $lib/auth/passkey.ts.
	$: has = (m: LoginMethod) => (m === 'passkey' && isNative ? false : $methodOffered(m));
	$: nothingOffered = $authConfigLoaded && !holonsId && !has('nostr') && !has('passkey');

	// Holons ID: this page leaves, and Splash finishes the trip on return.
	async function signInWithHolonsId() {
		if (busy) return;
		busy = 'holons-id';
		error = '';
		try {
			await startHolonsId({ lang: document.documentElement.lang || undefined });
		} catch (e) {
			error = (e as Error)?.message || 'Holons ID could not be reached.';
			errorSoft = false;
			busy = null;
		}
	}

	async function passkey(create = false) {
		if (busy) return;
		busy = 'passkey';
		error = '';
		try {
			dispatch('login', await signInWithPasskey({ create }));
		} catch (e) {
			const err = e instanceof AuthUiError ? e : new AuthUiError((e as Error)?.message || 'Sign-in failed.');
			error = err.message;
			errorSoft = err.kind === 'cancelled';
			if (err.kind !== 'unsupported') offerCreatePasskey = true;
		} finally {
			busy = null;
		}
	}

	function onNostrLogin(e: CustomEvent<ProviderLogin>) {
		error = '';
		dispatch('login', e.detail);
	}
</script>

<div class="card" in:fly={{ y: 24, duration: 400 }}>
	<div class="logo" aria-hidden="true"><MyHolonsIcon /></div>
	<h1 class="title">Welcome to Holons</h1>

	{#if sheet === 'nostr'}
		<NostrKeySheet on:login={onNostrLogin} on:back={() => { sheet = 'none'; error = ''; }} />
	{:else}
		<p class="subtitle">Your {words.holon}, your key. Pick how you'd like to sign in.</p>

		{#if holonsId}
			<button class="telegram holons-id" type="button" disabled={!!busy} on:click={signInWithHolonsId}>
				<span>{busy === 'holons-id' ? 'Opening Holons ID…' : 'Continue with Holons ID'}</span>
			</button>
			<p class="hint">Email, Google, Telegram or WhatsApp. Your key comes to this device.</p>
			{#if has('nostr')}
				<div class="divider" role="separator"><span>or</span></div>
			{/if}
		{/if}

		{#if has('nostr')}
			<button class="telegram nostr" type="button" disabled={!!busy} on:click={() => { sheet = 'nostr'; error = ''; }}>
				<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					<circle cx="8" cy="15" r="4.5" /><path d="M11.2 11.8 20 3M16 7l2.5 2.5M13.5 9.5 16 12" />
				</svg>
				<span>Sign in with your key</span>
				{#if !holonsId}<span class="pill">Recommended</span>{/if}
			</button>
		{/if}

		{#if nothingOffered}
			<p class="error error--soft" role="status">Sign-in isn't configured on this server yet.</p>
		{/if}

		{#if has('passkey')}
		{#if holonsId || has('nostr')}
			<div class="divider" role="separator"><span>or</span></div>
		{/if}

		<div class="tiles" style:grid-template-columns="minmax(0, 1fr)">
			<ProviderTile
				label="Passkey"
				hint={passkeyOk ? 'Face ID, Touch ID or security key' : 'Not available in this browser'}
				disabled={!passkeyOk || (!!busy && busy !== 'passkey')}
				busy={busy === 'passkey'}
				on:click={() => passkey(false)}
			>
				<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
					<circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.6 2.9-6 6.5-6 1.4 0 2.6.3 3.6.9" /><circle cx="17.5" cy="13.5" r="2.5" /><path d="M17.5 16v5l1.5-1.2M17.5 18.5l1.5 1" />
				</svg>
			</ProviderTile>
		</div>
		{/if}

		{#if offerCreatePasskey && passkeyOk && has('passkey')}
			<button class="link" type="button" disabled={!!busy} on:click={() => passkey(true)} transition:fade={{ duration: 150 }}>
				No passkey yet? Create one for this device
			</button>
		{/if}
	{/if}

	{#if error}
		<p class="error" class:error--soft={errorSoft} transition:fade={{ duration: 150 }} role="alert">{error}</p>
	{/if}
</div>

<style>
	.card {
		position: relative;
		width: 100%;
		max-width: 420px;
		padding: 2rem 1.75rem 1.5rem;
		border-radius: 1.25rem;
		background: color-mix(in srgb, var(--color-bg-secondary) 88%, transparent);
		border: 1px solid color-mix(in srgb, var(--color-border) 70%, transparent);
		box-shadow:
			0 30px 60px -20px rgba(0, 0, 0, 0.6),
			0 0 0 1px color-mix(in srgb, var(--color-accent) 12%, transparent) inset;
		backdrop-filter: blur(14px);
		text-align: center;
	}
	.logo {
		width: 72px;
		height: 72px;
		margin: 0 auto 1rem;
		filter: drop-shadow(0 0 22px color-mix(in srgb, var(--color-accent) 55%, transparent));
	}
	.title {
		margin: 0 0 0.375rem;
		font-size: 1.5rem;
		font-weight: 700;
		letter-spacing: -0.01em;
		color: var(--color-text-primary);
	}
	.subtitle {
		margin: 0 0 1.25rem;
		font-size: 0.9375rem;
		color: var(--color-text-secondary);
	}
	.telegram.holons-id {
		background: var(--color-accent, #0e6b66);
	}
	.hint {
		margin: 0.5rem 0 0;
		font-size: 0.8125rem;
		color: var(--color-text-secondary);
	}
	.telegram.nostr {
		background: var(--accent, #0e6b66);
	}
	.telegram {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.625rem;
		width: 100%;
		padding: 0.875rem 1rem;
		border: none;
		border-radius: 0.75rem;
		background: #2aabee;
		color: #fff;
		font-size: 1rem;
		font-weight: 600;
		cursor: pointer;
		transition: background 0.2s, transform 0.2s, box-shadow 0.2s;
	}
	.telegram svg {
		width: 1.375rem;
		height: 1.375rem;
	}
	.telegram:hover:not(:disabled) {
		background: #1d97d8;
		transform: translateY(-1px);
		box-shadow: 0 12px 24px -12px rgba(42, 171, 238, 0.7);
	}
	.telegram:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}
	.telegram:focus-visible {
		outline: 2px solid #fff;
		outline-offset: 2px;
	}
	.pill {
		position: absolute;
		top: -0.625rem;
		right: 0.75rem;
		padding: 0.125rem 0.5rem;
		border-radius: 999px;
		background: var(--color-bg-primary);
		border: 1px solid rgba(42, 171, 238, 0.6);
		color: #7cc9f5;
		font-size: 0.625rem;
		font-weight: 700;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}
	.divider {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		margin: 1.25rem 0 0.875rem;
		color: var(--color-text-muted);
		font-size: 0.75rem;
	}
	.divider::before,
	.divider::after {
		content: '';
		flex: 1;
		height: 1px;
		background: var(--color-border);
	}
	.tiles {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 0.5rem;
	}
	@media (max-width: 380px) {
		.tiles {
			grid-template-columns: 1fr !important;
		}
	}
	.link {
		margin-top: 0.75rem;
		border: none;
		background: none;
		color: var(--color-accent-light);
		font-size: 0.8125rem;
		cursor: pointer;
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.error {
		margin: 0.875rem 0 0;
		font-size: 0.8125rem;
		color: #f87171;
	}
	.error--soft {
		color: var(--color-text-secondary);
	}
</style>
