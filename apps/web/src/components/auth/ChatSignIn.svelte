<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors -->
<script lang="ts">
	// Sign in with WhatsApp or Signal: show a one-time code and a way to send
	// it to the deployment's bot from the person's own account, then wait for
	// the bot to vouch for it (/api/auth/chat/status). WhatsApp opens the chat
	// with the message filled in; Signal opens the chat and the person types it.
	// On a computer a QR code carries the same link to the phone.
	import { createEventDispatcher, onDestroy, onMount } from 'svelte';
	import { apiFetch, isNative } from '$lib/native/api';

	export let provider: 'whatsapp' | 'signal';

	const dispatch = createEventDispatcher<{ back: void }>();
	const NAME = { whatsapp: 'WhatsApp', signal: 'Signal' } as const;

	type Started = { code: string; ticket: string; url: string; number: string; text: string; expiresAt: number };
	let started: Started | null = null;
	let qr = '';
	let error = '';
	let finishing = false;
	let copied = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let stopped = false;

	const returnTo = () => window.location.pathname + window.location.search;
	const touch = () => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

	async function start() {
		error = '';
		started = null;
		qr = '';
		try {
			const native = isNative ? await (await import('$lib/native/login')).beginMagicLink() : undefined;
			const res = await apiFetch('/api/auth/chat/start', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ provider, returnTo: returnTo(), native })
			});
			const body = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(body?.error || `Could not start ${NAME[provider]} sign-in.`);
			started = body as Started;
			if (!touch()) {
				const QR = await import('qrcode');
				qr = await QR.toDataURL(started.url, { margin: 1, width: 192 });
			}
			schedule(2500);
		} catch (e) {
			error = (e as Error)?.message || `Could not start ${NAME[provider]} sign-in.`;
		}
	}

	function schedule(ms: number) {
		if (stopped) return;
		if (timer) clearTimeout(timer);
		timer = setTimeout(poll, ms);
	}

	async function poll() {
		if (!started || stopped || finishing) return;
		if (document.visibilityState === 'hidden') return schedule(2000);
		try {
			const res = await apiFetch('/api/auth/chat/status', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ticket: started.ticket })
			});
			const body = await res.json().catch(() => ({}));
			if (!res.ok) {
				error = body?.error || 'This sign-in can no longer be used.';
				started = null;
				return;
			}
			if (body.pending) return schedule(2000);
			finishing = true;
			if (body.native) {
				const { redeemMagicHandoff } = await import('$lib/native/login');
				if (await redeemMagicHandoff(body.handoff)) window.location.reload();
				else {
					finishing = false;
					error = 'The app could not finish signing in. Start again.';
				}
				return;
			}
			window.location.href = body.returnTo || '/';
		} catch {
			schedule(4000); // offline for a moment: keep waiting
		}
	}

	function onVisible() {
		if (document.visibilityState === 'visible' && started && !finishing) schedule(0);
	}

	async function copy() {
		if (!started) return;
		try {
			await navigator.clipboard.writeText(started.text);
			copied = true;
			setTimeout(() => (copied = false), 1500);
		} catch {
			/* the text stays selectable */
		}
	}

	onMount(() => {
		document.addEventListener('visibilitychange', onVisible);
		void start();
	});
	onDestroy(() => {
		stopped = true;
		if (timer) clearTimeout(timer);
		if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
	});
</script>

<div class="chat" aria-live="polite">
	{#if finishing}
		<p class="hint">Signed in. One moment…</p>
	{:else if started}
		<p class="hint">
			Send this message to the Holons bot on {NAME[provider]} from your own account:
		</p>
		<button class="code" type="button" on:click={copy} title="Copy">
			<span>{started.text}</span>
			<small>{copied ? 'Copied' : 'Copy'}</small>
		</button>
		<a class="account open" href={started.url} target="_blank" rel="noopener noreferrer">
			{provider === 'whatsapp' ? 'Open WhatsApp and send it' : 'Open Signal'}
		</a>
		{#if qr}
			<img class="qr" src={qr} width="192" height="192" alt="QR code: open {NAME[provider]} on your phone" />
			<p class="hint small">Or scan with your phone.</p>
		{/if}
		<p class="hint small">
			The bot's number: <strong>+{started.number}</strong>. The bot asks you to confirm: reply YES,
			and this page continues by itself. Never send a code someone else gave you.
		</p>
		<p class="waiting"><span class="dot" aria-hidden="true"></span> Waiting for your message…</p>
	{:else if error}
		<p class="error" role="alert">{error}</p>
		<button class="account" type="button" on:click={start}>Try again</button>
	{:else}
		<p class="hint">Starting…</p>
	{/if}
	<button class="link" type="button" on:click={() => dispatch('back')}>Other ways to sign in</button>
</div>

<style>
	.chat {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.625rem;
	}
	.hint {
		margin: 0;
		font-size: 0.875rem;
		color: var(--color-text-secondary);
	}
	.hint.small {
		font-size: 0.75rem;
	}
	.code {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		width: 100%;
		padding: 0.75rem 1rem;
		border-radius: 0.75rem;
		border: 1px dashed var(--color-accent);
		background: var(--color-bg-primary);
		color: var(--color-text-primary);
		font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
		font-size: 1.125rem;
		font-weight: 700;
		letter-spacing: 0.04em;
		cursor: pointer;
		user-select: all;
	}
	.code small {
		font-family: inherit;
		font-size: 0.6875rem;
		font-weight: 600;
		letter-spacing: 0;
		color: var(--color-text-muted);
	}
	.account {
		display: block;
		box-sizing: border-box;
		width: 100%;
		padding: 0.75rem 1rem;
		border-radius: 0.75rem;
		border: 1px solid var(--color-border);
		background: var(--color-bg-primary);
		color: var(--color-text-primary);
		font-size: 0.9375rem;
		font-weight: 600;
		text-decoration: none;
		cursor: pointer;
	}
	.account:hover {
		border-color: var(--color-accent);
	}
	.account:focus-visible,
	.code:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
	.qr {
		border-radius: 0.5rem;
		background: #fff;
	}
	.waiting {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin: 0.25rem 0 0;
		font-size: 0.8125rem;
		color: var(--color-text-secondary);
	}
	.dot {
		width: 0.5rem;
		height: 0.5rem;
		border-radius: 50%;
		background: var(--color-accent);
		animation: pulse 1.2s ease-in-out infinite;
	}
	@media (prefers-reduced-motion: reduce) {
		.dot {
			animation: none;
		}
	}
	@keyframes pulse {
		50% {
			opacity: 0.3;
		}
	}
	.error {
		margin: 0;
		font-size: 0.8125rem;
		color: #f87171;
	}
	.link {
		margin-top: 0.25rem;
		border: none;
		background: none;
		color: var(--color-accent-light);
		font-size: 0.8125rem;
		cursor: pointer;
		text-decoration: underline;
		text-underline-offset: 3px;
	}
</style>
