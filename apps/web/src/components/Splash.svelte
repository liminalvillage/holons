<script lang="ts">
	import { apiFetch, isNative } from '$lib/native/api';
	import { onMount, createEventDispatcher } from 'svelte';
	import { fade, fly } from 'svelte/transition';
	import { telegramStore, type TelegramUser } from '$lib/stores/telegram';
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

	// View states — loading (restoring a session), the sign-in card, or the
	// one-click confirmation that redeems an emailed sign-in link.
	// 'open-app': an emailed link the app asked for, opened in a browser.
	type View = 'loading' | 'welcome' | 'magic' | 'open-app';
	let view: View = skipLoading ? 'welcome' : 'loading';

	let error = '';

	// A magic link lands on `/#magic=<token>`: the token rides in the fragment
	// (never sent to servers or Referers) and is redeemed only on a click, so
	// mail scanners that prefetch links cannot burn it.
	//
	// A link the native app asked for lands on `/auth/app#magic=…` (a
	// universal / App Link). Redeeming it yields a handoff sealed to the app,
	// never a browser session: in the app it is exchanged right here; in a
	// browser the person gets an "Open in the app" button (the app scheme).
	let magicToken = '';
	let magicBusy = false;
	let openAppUrl = '';
	function takeMagicToken(): string {
		const m = /^#magic=([\w.-]+)$/.exec(window.location.hash);
		if (!m) return '';
		history.replaceState(history.state, '', window.location.pathname + window.location.search);
		return m[1];
	}

	async function redeemMagicLink() {
		if (magicBusy) return;
		magicBusy = true;
		error = '';
		try {
			const res = await apiFetch('/api/auth/email/verify', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ token: magicToken })
			});
			const body = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(body?.error || 'This sign-in link is not valid.');
			magicToken = '';
			if (body?.native) {
				if (!isNative) {
					openAppUrl = String(body.open ?? '');
					view = 'open-app';
					return;
				}
				const { redeemMagicHandoff } = await import('$lib/native/login');
				if (!(await redeemMagicHandoff(String(body.handoff ?? ''))))
					throw new Error('This sign-in link was requested for another sign-in attempt. Request a new one.');
				view = 'loading';
				await restoreFromServer();
				return;
			}
			const rt = typeof body.returnTo === 'string' ? body.returnTo : '/';
			if (rt !== window.location.pathname + window.location.search) {
				window.location.replace(rt);
				return;
			}
			view = 'loading';
			await restoreFromServer();
		} catch (e) {
			error = (e as Error)?.message || 'Sign-in failed.';
			magicToken = '';
			view = 'welcome';
		} finally {
			magicBusy = false;
		}
	}

	// The app hands a universal link's token over through the fragment
	// (native/platform.ts), possibly after this card has mounted.
	function onHashChange() {
		if (skipLoading || magicBusy) return;
		const token = takeMagicToken();
		if (token) {
			magicToken = token;
			error = '';
			view = 'magic';
		}
	}
	onMount(() => {
		window.addEventListener('hashchange', onHashChange);
		return () => window.removeEventListener('hashchange', onHashChange);
	});

	onMount(async () => {
		// In modal mode (skipLoading), skip auto-login logic and just show welcome.
		if (skipLoading) {
			view = 'welcome';
			return;
		}

		// Back from Holons ID: the key it handed over signs in like any key.
		try {
			const back = await finishHolonsId();
			if (back) {
				await nostrStore.init();
				await authStore.completeLogin(back);
				handleKeyIdentity(back.identity);
				return;
			}
		} catch (e) {
			error = (e as Error)?.message || 'Sign-in failed.';
			view = 'welcome';
			return;
		}

		magicToken = takeMagicToken();
		if (magicToken) {
			view = 'magic';
			return;
		}

		// Show the welcome screen after an explicit logout instead of re-logging in.
		const justLoggedOut = sessionStorage.getItem('just_logged_out') === 'true';
		if (justLoggedOut) {
			sessionStorage.removeItem('just_logged_out');
			view = 'welcome';
			return;
		}

		// Key-based sessions (passkey / Nostr key / wallet) restore from local
		// state alone — no network. Telegram restores via the session cookie
		// (the OIDC callback set it; in dev the server mints one automatically).
		// Splash mounts before the layout's own nostrStore.init() (children
		// mount first), so hydrate the cached key here — init is idempotent.
		await nostrStore.init();
		const local = authStore.restore();
		if (local) {
			handleKeyIdentity(local);
			return;
		}
		await restoreFromServer();
	});

	// Cookie-backed sessions: Telegram, or an email / OIDC sign-in whose key
	// the server's custody derives (adopted like a key identity: the holon id
	// is the pubkey).
	async function restoreFromServer() {
		const restored = await telegramStore.init();
		const state = telegramStore.getState();

		// Signer custody (org edition): the key stays in the tenant NIP-46
		// signer; connect this tab's client key before anything signs.
		if (restored?.signer && restored.identity) {
			// The session cookie is still good: a slow relay or a signer that
			// is restarting is no reason to ask for a new sign-in link. Retry
			// with backoff before giving up.
			let connected = false;
			for (let attempt = 0; attempt < 4 && !connected; attempt++) {
				if (attempt) await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
				try {
					await authStore.adoptRemote(restored.identity);
					connected = true;
				} catch (err) {
					console.error(`Remote signer connection failed (attempt ${attempt + 1}):`, err);
				}
			}
			if (!connected) {
				view = 'welcome';
				return;
			}
			if (restored.user) handleTelegramUser(restored.user as TelegramUser);
			else handleKeyIdentity(restored.identity);
			return;
		}

		if (restored?.user || state.user) {
			handleTelegramUser((restored?.user as TelegramUser) ?? state.user!);
		} else if (restored?.identity && restored.nostrPrivateKey) {
			authStore.adoptCustodial(restored.identity, restored.nostrPrivateKey);
			handleKeyIdentity(restored.identity);
		} else {
			view = 'welcome';
		}
	}

	// Hand a verified Telegram user to the layout, which owns HoloSphere init,
	// the telegram_mappings write, and routing. The signing key is already in
	// nostrStore (set by telegramStore from the verified session).
	function handleTelegramUser(user: TelegramUser) {
		const state = telegramStore.getState();
		const name = user.username
			? `@${user.username}'s Holon`
			: `${user.first_name}'s Holon`;
		authStore.markTelegram({
			provider: 'telegram',
			pubkey: state.nostrPublicKey ?? '',
			subject: String(user.id),
			label: user.username ? `@${user.username}` : user.first_name
		});
		dispatch('authenticated', {
			publicKey: state.nostrPublicKey ?? String(user.id),
			holonName: name,
			telegramUserId: user.id,
			mode: 'telegram'
		});
	}

	// Key-based identities: the holon id IS the pubkey, so no telegramUserId.
	function handleKeyIdentity(identity: AuthIdentity) {
		// A personal holon is named only after a real name: a shortened npub or
		// a wallet address is a stand-in, and "npub1…'s Holon" would be written
		// as the holon's name. Unnamed, the person's key is named by their
		// profile wherever it shows.
		// An email address is not a name either.
		const who =
			identity.label &&
			identity.provider !== 'passkey' &&
			identity.provider !== 'email' &&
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

	// Kick off the OIDC redirect flow.
	function signIn() {
		error = '';
		telegramStore.login();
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

{:else if view === 'magic'}
	<div class="splash-container" transition:fade={{ duration: 300 }}>
		<div class="card-slot">
			<div class="magic-card" in:fly={{ y: 24, duration: 400 }}>
				<div class="logo-icon magic-logo" aria-hidden="true"><MyHolonsIcon /></div>
				<h1>Finish signing in</h1>
				<p>Continue to sign in with the link from your email.</p>
				<button type="button" class="magic-btn" disabled={magicBusy} on:click={redeemMagicLink}>
					{magicBusy ? 'Signing in…' : 'Sign in'}
				</button>
			</div>
		</div>
	</div>
{:else if view === 'open-app'}
	<div class="splash-container" transition:fade={{ duration: 300 }}>
		<div class="card-slot">
			<div class="magic-card" in:fly={{ y: 24, duration: 400 }}>
				<div class="logo-icon magic-logo" aria-hidden="true"><MyHolonsIcon /></div>
				<h1>Continue in the app</h1>
				<p>You asked for this link in the Holons app. Open the app to finish signing in there.</p>
				{#if openAppUrl}
					<a class="magic-btn" href={openAppUrl}>Open in the Holons app</a>
				{/if}
				<p>Not on that phone? Open the email on the device where you asked for it, or request a new link.</p>
			</div>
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
			<LoginCard on:telegram={signIn} on:login={onProviderLogin} />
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

	.magic-card {
		width: 100%;
		max-width: 420px;
		padding: 2rem 1.75rem 1.5rem;
		border-radius: 1.25rem;
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		text-align: center;
		color: var(--color-text-primary);
	}
	.magic-card h1 {
		margin: 0 0 0.375rem;
		font-size: 1.5rem;
	}
	.magic-card p {
		margin: 0 0 1.25rem;
		color: var(--color-text-secondary);
	}
	.magic-logo {
		width: 72px;
		height: 72px;
		margin: 0 auto 1rem;
	}
	.magic-btn {
		width: 100%;
		padding: 0.875rem 1rem;
		border: none;
		border-radius: 0.75rem;
		background: var(--accent, #0e6b66);
		color: #fff;
		font-size: 1rem;
		font-weight: 600;
		cursor: pointer;
	}
	a.magic-btn {
		display: block;
		box-sizing: border-box;
		text-align: center;
		text-decoration: none;
	}
	.magic-btn:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}
	.magic-btn:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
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
