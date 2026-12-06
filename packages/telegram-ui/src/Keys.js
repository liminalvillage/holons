// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// /key — a member's Nostr identity, in their private chat with the bot.
//
// Every Telegram member has a Nostr key the service DERIVES for them (from
// their Telegram id + NOSTR_DERIVATION_SECRET — the same key the web login
// and the kiosk's shift signups use). Whoever holds that secret can sign as
// the member, so the way out of that custody is the member's OWN key: this
// command lets them
//
//   • see their public key (npub) and which other keys are linked to them,
//   • export the derived secret key (nsec) — into this private chat only,
//     as a spoiler, with the warning it deserves — so they can use it in a
//     Nostr client of their choice,
//   • link a key they already hold, after proving control of it: they post
//     a one-time code from that key, the bot finds the note on the relays,
//     and `@holons/core/users` records the link. The kind-31926 attestation
//     the projection layer publishes then lists every key as one person
//     (see docs/shifts-elinor.md → Identity attestations),
//   • unlink a key,
//   • `/linkcode` — the one link code every bot shares (`@holons/core/sandbox`
//     linkCode). In a private chat: no argument gives a personal code (to
//     send to the WhatsApp/Signal bot privately), a code redeems one issued
//     there — either way that account's derived key is seated in this
//     person's holon (the Telegram id) and listed in `linkedKeys`, through
//     the one redemption `redeemHolonLink`. No proof note: the service
//     derived both keys, so the code that went privately to one account and
//     came back from the other is the proof. In a group: a group admin gets
//     a group code for the group's holon (its chat id), so a WhatsApp or
//     Signal group can join the same holon; a group's holon is fixed, so a
//     code is never redeemed in a Telegram group.
//
// Everything secret is scoped to private chats: a group never sees one.

import { Markup } from 'telegraf';
import { botKeys } from './custody.js';
import { chatLinkSecret } from '@holons/core/auth';
import { toNpub, toNsec } from '@holons/core/nostr';
import { seatMembers } from '@holons/core/protocol';
import {
  TELEGRAM_PROVIDER,
  issueLinkCode,
  redeemHolonLink,
  storeLinkCode,
} from '@holons/core/sandbox';
import {
  buildKeyLinkChallenge,
  getLinkedKeys,
  keyLinkProofByCodeFilter,
  keyLinkProofFilter,
  keyLinkProofPubkey,
  linkUserKey,
  normalizePubkey,
  parseKeyLinkPayload,
  unlinkUserKey,
  verifyKeyLinkProof,
  KEY_LINK_TTL_SEC,
} from '@holons/core/users';
import { shiftRelaysFromEnv } from './Shifts.js';
import { askArgs } from './AskMissing.js';
import { holonText } from '../utils/holonNoun.js';
import { isAdmin as isChatAdmin } from './utilities.js';

const ACTION = {
  export: 'key_export',
  link: 'key_link',
  verify: 'key_verify',
  cancel: 'key_cancel',
  unlink: 'key_unlink_', // + hex pubkey
  refresh: 'key_refresh',
};

/** Public relays most clients post to, checked besides the configured ones. */
const PUBLIC_RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.nostr.band',
];

/** Relays the proof lookup queries: KEY_LINK_RELAYS, else ours + the usual public ones. */
export function keyLinkRelaysFromEnv(env = process.env) {
  const own = (env.KEY_LINK_RELAYS || '')
    .split(',')
    .map(r => r.trim())
    .filter(Boolean);
  if (own.length) return own;
  return [...new Set([...shiftRelaysFromEnv(env), ...PUBLIC_RELAYS])];
}

const short = pk => `${pk.slice(0, 8)}…${pk.slice(-4)}`;

const SURFACE_NAMES = { whatsapp: 'WhatsApp', signal: 'Signal' };

/** Readable answers to `redeemHolonLink` refusals, in a private chat. */
const LINK_REFUSALS = {
  'unknown-code':
    'I do not know that code. Check it, or get a new one with /linkcode in a private chat with the WhatsApp or Signal bot.',
  expired: 'That code has expired. Get a new one with /linkcode.',
  used: 'That code was already used. Get a new one with /linkcode.',
  'wrong-scope':
    'That is a group link code: a group admin uses it in the group on the other app, mentioning the bot with /linkcode <code>.',
  'same-account':
    'That code came from this very account — send it from your other account.',
  'both-telegram': 'Two Telegram accounts cannot be merged into one person.',
  'no-telegram-side': 'That code cannot link to this account.',
  'linked-elsewhere':
    'That account is already linked to another Telegram account. Its owner has to unlink it first (/key).',
  'cannot-seat': 'I cannot link that account from here. Try again later.',
};

async function defaultPool() {
  const pool = await import('nostr-tools/pool');
  if (globalThis.WebSocket === undefined) {
    const { default: WS } = await import('ws');
    pool.useWebSocketImplementation(WS);
  }
  return new pool.SimplePool();
}

export default class Keys {
  /**
   * @param {import('telegraf').Telegraf|null} bot
   * @param {object} db HoloSphere (users lens)
   * @param {object} [options]
   * @param {string} [options.derivationSecret]
   * @param {string[]} [options.relays] where to look for link proofs
   * @param {{querySync: Function}} [options.pool] injectable relay pool
   * @param {(userId: string|number) => void} [options.onLinkedKeysChanged]
   *   called after a link/unlink so the projection host drops its cache
   * @param {() => number} [options.now] unix seconds, for tests
   * @param {string} [options.linkSecret] the link-code secret (default:
   *   from the custody, the one every chat bot of the deployment shares)
   * @param {(ctx: object) => Promise<boolean>} [options.isAdmin] whether the
   *   sender is an admin of the group (default: the chat's admin list)
   */
  constructor(bot, db, options = {}) {
    this.bot = bot;
    this.db = db;
    this.keys = botKeys(options.derivationSecret);
    this.relays = options.relays ?? keyLinkRelaysFromEnv();
    this.poolPromise = options.pool ? Promise.resolve(options.pool) : null;
    this.onLinkedKeysChanged = options.onLinkedKeysChanged ?? (() => {});
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
    /** @type {Map<string, {challenge?: object, awaitingKey?: boolean, at: number}>} */
    this.pending = new Map();
    this.linkSecretPromise = options.linkSecret
      ? Promise.resolve(options.linkSecret)
      : null;
    this.isAdmin = options.isAdmin ?? isChatAdmin;

    if (bot) {
      bot.command('key', ctx => this.command(ctx));
      bot.command('linkcode', ctx => this.linkCodeCommand(ctx));
      bot.action(ACTION.export, ctx => this.exportKey(ctx));
      bot.action(ACTION.link, ctx => this.askForKey(ctx));
      bot.action(ACTION.verify, ctx => this.verify(ctx));
      bot.action(ACTION.cancel, ctx => this.cancel(ctx));
      bot.action(ACTION.refresh, ctx => this.overview(ctx, true));
      bot.action(new RegExp(`^${ACTION.unlink}([0-9a-f]{64})$`), ctx =>
        this.unlink(ctx)
      );
      // A pasted npub in the private chat while a link is pending.
      bot.hears(/^(?:nostr:)?(npub1[02-9ac-hj-np-z]+|[0-9a-fA-F]{64})$/i, ctx =>
        this.onKeyText(ctx)
      );
    }
  }

  // ---------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------

  /** Telegraf exposes answerCbQuery on every ctx; only a real callback may use it. */
  isCallback(ctx) {
    return Boolean(ctx.callbackQuery);
  }

  isPrivate(ctx) {
    const type = ctx.chat?.type ?? ctx.callbackQuery?.message?.chat?.type;
    return type === 'private';
  }

  user(ctx) {
    const from = ctx.from ?? ctx.callbackQuery?.from;
    return from
      ? {
          id: from.id,
          username: from.username,
          first_name: from.first_name,
          last_name: from.last_name,
        }
      : null;
  }

  derived(userId) {
    return this.keys?.memberKey(userId) ?? null;
  }

  pendingFor(userId) {
    const p = this.pending.get(String(userId));
    if (!p) return null;
    if (this.now() - p.at > KEY_LINK_TTL_SEC) {
      this.pending.delete(String(userId));
      return null;
    }
    return p;
  }

  async pool() {
    return (this.poolPromise ??= defaultPool());
  }

  /** The link-code secret shared with the chat bots; null without custody. */
  async linkSecret() {
    if (!this.linkSecretPromise) {
      if (!this.keys?.custody) return null;
      this.linkSecretPromise = chatLinkSecret(this.keys.custody);
    }
    return this.linkSecretPromise.catch(() => null);
  }

  // ---------------------------------------------------------------------
  // /key
  // ---------------------------------------------------------------------

  async command(ctx) {
    if (!this.isPrivate(ctx)) {
      await ctx.reply(
        '🔑 Your key is personal — open a private chat with me and send /key there.'
      );
      return;
    }
    const text = ctx.message?.text ?? '';
    const [, verb, arg] = text.trim().split(/\s+/);
    if (verb === 'link' && arg) return this.startLink(ctx, arg);
    if (verb === 'unlink' && arg) return this.unlink(ctx, arg);
    if (verb === 'link' || verb === 'unlink') {
      // The verb without its key: ask for it, then run the command again.
      // Where no dialogue can be held, the overview (with its buttons) stands.
      const asked = await askArgs(
        ctx,
        [
          {
            key: 'key',
            ask: verb === 'link' ? 'ask_key_link_key' : 'ask_key_unlink_key',
            question:
              verb === 'link'
                ? 'Which public key do you want to link? Send an npub1… or a 64-hex pubkey.'
                : 'Which public key do you want to unlink? Send an npub1… or a 64-hex pubkey.',
            validate: s => Boolean(normalizePubkey(s)),
            error: 'ask_err_key_link_key',
            errorText:
              "That doesn't look like a public key — send an npub1… or a 64-hex pubkey.",
          },
        ],
        ctx => this.command(ctx),
        { prefix: verb }
      );
      if (asked) return;
    }
    return this.overview(ctx);
  }

  /** The member's identity: npub, linked keys, and what they can do about it. */
  async overview(ctx, edit = false) {
    const user = this.user(ctx);
    if (!user) return;
    const derived = this.derived(user.id);
    if (!derived) {
      const msg =
        'Signing keys are not configured on this bot (NOSTR_DERIVATION_SECRET missing).';
      return edit ? ctx.answerCbQuery(msg) : ctx.reply(msg);
    }
    const linked = await getLinkedKeys(this.db, user).catch(() => []);
    const lines = [
      '🔑 <b>Your Holons key</b>',
      '',
      'Your public key — share it, sign up to shifts with it in any Nostr client:',
      `<code>${toNpub(derived.publicKey)}</code>`,
    ];
    if (linked.length) {
      lines.push('', '<b>Linked keys</b> (count as you on every board):');
      for (const pk of linked) lines.push(`• <code>${toNpub(pk)}</code>`);
    } else {
      lines.push(
        '',
        'No other key linked yet. If you already use a Nostr client, link its key so both count as you.'
      );
    }
    const buttons = [
      [Markup.button.callback('📤 Export secret key', ACTION.export)],
      [Markup.button.callback('🔗 Link a key I hold', ACTION.link)],
      ...linked.map(pk => [
        Markup.button.callback(`✕ Unlink ${short(pk)}`, ACTION.unlink + pk),
      ]),
    ];
    const payload = {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard(buttons),
    };
    if (edit && ctx.editMessageText) {
      await ctx.answerCbQuery?.();
      await ctx
        .editMessageText(lines.join('\n'), payload)
        .catch(() => ctx.reply(lines.join('\n'), payload));
    } else {
      await ctx.reply(lines.join('\n'), payload);
    }
  }

  /** The derived secret, into the private chat, as a spoiler. */
  async exportKey(ctx) {
    if (!this.isPrivate(ctx))
      return ctx.answerCbQuery?.('Only in a private chat.');
    const user = this.user(ctx);
    const derived = user && this.derived(user.id);
    if (!derived)
      return ctx.answerCbQuery?.('Signing keys are not configured.');
    await ctx.answerCbQuery?.();
    await ctx.reply(
      [
        '⚠️ <b>Anyone with this key can act as you.</b> Paste it into your Nostr client, then delete this message.',
        '',
        `<tg-spoiler><code>${toNsec(derived.privateKey)}</code></tg-spoiler>`,
        '',
        'This key is derived by the Holons service; the service can always sign as it. For a key nobody else can derive, link one of your own (🔗 Link a key I hold).',
      ].join('\n'),
      { parse_mode: 'HTML' }
    );
  }

  /** Button: ask for the key to link. */
  async askForKey(ctx) {
    if (!this.isPrivate(ctx))
      return ctx.answerCbQuery?.('Only in a private chat.');
    const user = this.user(ctx);
    if (!user) return;
    this.pending.set(String(user.id), { awaitingKey: true, at: this.now() });
    await ctx.answerCbQuery?.();
    await ctx.reply(
      'Send me the public key to link — an <code>npub1…</code> or 64-hex pubkey — or use <code>/key link npub1…</code>.',
      { parse_mode: 'HTML' }
    );
  }

  /** A pasted key while a link is pending. */
  async onKeyText(ctx) {
    if (!this.isPrivate(ctx)) return;
    const user = this.user(ctx);
    const p = user && this.pendingFor(user.id);
    if (!p?.awaitingKey) return;
    return this.startLink(ctx, ctx.message.text);
  }

  /** Issue the challenge for a key. */
  async startLink(ctx, input) {
    if (!this.isPrivate(ctx)) return ctx.reply('Only in a private chat.');
    const user = this.user(ctx);
    if (!user) return;
    const pk = normalizePubkey(input);
    if (!pk) {
      return ctx.reply(
        "That doesn't look like a public key — send an npub1… or a 64-hex pubkey."
      );
    }
    const derived = this.derived(user.id);
    if (derived && pk === derived.publicKey) {
      return ctx.reply('That is already your Holons key — nothing to link.');
    }
    const linked = await getLinkedKeys(this.db, user).catch(() => []);
    if (linked.includes(pk))
      return ctx.reply('That key is already linked to you.');

    const challenge = buildKeyLinkChallenge(user.id, pk, { now: this.now() });
    this.pending.set(String(user.id), { challenge, at: challenge.issuedAt });
    await ctx.reply(
      [
        `To prove you hold <code>${toNpub(pk)}</code>, post a note from that key containing exactly:`,
        '',
        `<code>${challenge.code}</code>`,
        '',
        `Any Nostr client will do. Then tap <b>Verify</b> (within ${Math.round(KEY_LINK_TTL_SEC / 60)} minutes). You can delete the note afterwards.`,
      ].join('\n'),
      {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([
          [
            Markup.button.callback('✅ Verify', ACTION.verify),
            Markup.button.callback('Cancel', ACTION.cancel),
          ],
        ]),
      }
    );
  }

  /**
   * The screen's turn of the flow (`/start keylink_<code>_<keyprefix>`):
   * the kiosk or the web signed and published the proof note with the key
   * it holds and sent the person here. Find the note by its code, check the
   * author matches the prefix and it is fresh, and link that key to whoever
   * tapped. A code is honoured once — the note is public, so a second tap
   * from another account must not annex the same key.
   */
  async acceptDeepLink(ctx, payload) {
    if (!this.isPrivate(ctx)) return ctx.reply('Only in a private chat.');
    const user = this.user(ctx);
    if (!user) return;
    const parsed = parseKeyLinkPayload(payload);
    if (!parsed) return ctx.reply('That link is not one I can read.');
    const now = this.now();
    this.usedCodes ??= new Map();
    for (const [code, at] of this.usedCodes)
      if (now - at > KEY_LINK_TTL_SEC) this.usedCodes.delete(code);
    if (this.usedCodes.has(parsed.code)) {
      return ctx.reply(
        'That link was already used. Start again from the screen.'
      );
    }
    let events = [];
    try {
      const pool = await this.pool();
      events = await pool.querySync(
        this.relays,
        keyLinkProofByCodeFilter(parsed.code, { now }),
        { maxWait: 6000 }
      );
    } catch (err) {
      console.error('[keys] proof lookup failed:', err);
    }
    const pk = keyLinkProofPubkey(events, parsed, { now });
    if (!pk) {
      return ctx.reply(
        'I could not find a fresh proof for that key yet. Give the relays a moment and tap the link again, or start over from the screen.'
      );
    }
    const derived = this.derived(user.id);
    if (derived && pk === derived.publicKey) {
      return ctx.reply('That is already your Holons key — nothing to link.');
    }
    const linked = await getLinkedKeys(this.db, user).catch(() => []);
    if (linked.includes(pk)) {
      this.usedCodes.set(parsed.code, now);
      return ctx.reply('That key is already linked to you.');
    }
    this.usedCodes.set(parsed.code, now);
    const keys = await linkUserKey(this.db, user, pk);
    this.onLinkedKeysChanged(user.id);
    await ctx.reply(
      `🔗 Linked <code>${toNpub(pk)}</code>. ${keys.length} linked key${keys.length === 1 ? '' : 's'} now count as you on every board — ${holonText('your {@holons}')} will seat it on their next refresh.`,
      { parse_mode: 'HTML' }
    );
    return this.overview(ctx);
  }

  /** Look for the proof note and record the link. */
  async verify(ctx) {
    if (!this.isPrivate(ctx))
      return ctx.answerCbQuery?.('Only in a private chat.');
    const user = this.user(ctx);
    const p = user && this.pendingFor(user.id);
    if (!p?.challenge) {
      return ctx.answerCbQuery?.('No link in progress — use /key link npub1…', {
        show_alert: true,
      });
    }
    let events = [];
    try {
      const pool = await this.pool();
      events = await pool.querySync(
        this.relays,
        keyLinkProofFilter(p.challenge),
        {
          maxWait: 6000,
        }
      );
    } catch (err) {
      console.error('[keys] proof lookup failed:', err);
    }
    if (!verifyKeyLinkProof(events, p.challenge, { now: this.now() })) {
      return ctx.answerCbQuery?.(
        'Not found yet. Posted? Give the relays a moment and tap Verify again.',
        { show_alert: true }
      );
    }
    this.pending.delete(String(user.id));
    const keys = await linkUserKey(this.db, user, p.challenge.pubkey);
    this.onLinkedKeysChanged(user.id);
    await ctx.answerCbQuery?.('Linked ✓');
    await ctx.reply(
      `🔗 Linked <code>${toNpub(p.challenge.pubkey)}</code>. ${keys.length} linked key${keys.length === 1 ? '' : 's'} now count as you on every board.`,
      { parse_mode: 'HTML' }
    );
    return this.overview(ctx);
  }

  async cancel(ctx) {
    const user = this.user(ctx);
    if (user) this.pending.delete(String(user.id));
    await ctx.answerCbQuery?.('Cancelled');
    await ctx.editMessageReplyMarkup?.(undefined).catch(() => {});
  }

  // ---------------------------------------------------------------------
  // /linkcode — one link code for groups and people
  // ---------------------------------------------------------------------

  async linkCodeCommand(ctx) {
    const user = this.user(ctx);
    if (!user) return;
    const arg = (ctx.message?.text ?? '').trim().split(/\s+/).slice(1).join('');
    const secret = await this.linkSecret();
    if (!secret) {
      return ctx.reply(
        'Link codes are not configured on this bot (NOSTR_DERIVATION_SECRET missing).'
      );
    }
    if (!this.isPrivate(ctx)) {
      if (!arg) return this.issueGroupCode(ctx, user, secret);
      if (/^me$/i.test(arg))
        return ctx.reply(
          '🔗 Your personal link code is private — send /linkcode to me in a private chat.'
        );
      // A Telegram group's holon is its own chat id: nothing to rebind.
      return ctx.reply(
        "🔗 A Telegram group's holon is fixed, so a link code cannot be used here. Do it the other way round: send /linkcode here (group admins), and use that code in the WhatsApp or Signal group. If you just posted a personal code here, ask for a new one."
      );
    }
    if (!arg || /^me$/i.test(arg))
      return this.issuePersonCode(ctx, user, secret);
    return this.redeemPersonCode(ctx, user, secret, arg);
  }

  /** Link codes run on the same clock as the rest of /key (ms). */
  nowMs() {
    return this.now() * 1000;
  }

  /** A personal code for this Telegram person, to redeem with a chat bot. */
  async issuePersonCode(ctx, user, secret) {
    const derived = this.derived(user.id);
    if (!derived) {
      return ctx.reply(
        'Signing keys are not configured on this bot (NOSTR_DERIVATION_SECRET missing).'
      );
    }
    const { code, record } = issueLinkCode({
      scope: 'person',
      provider: TELEGRAM_PROVIDER,
      key: derived.publicKey,
      personalHolon: String(user.id),
      secret,
      now: this.nowMs(),
    });
    await storeLinkCode(this.db, record);
    const minutes = Math.round((record.expiresAt - record.issuedAt) / 60000);
    return ctx.reply(
      [
        `🔗 Your one-time link code: <code>${code}</code>`,
        '',
        `Send it in a <b>private chat</b> with the Holons WhatsApp (or Signal) bot: <code>/linkcode ${code}</code>`,
        `It works once, for ${minutes} minutes. Do not share it: whoever sends it links their account to you.`,
        '(Started on WhatsApp instead? Send /linkcode to the bot there and send me the code it gives you.)',
      ].join('\n'),
      { parse_mode: 'HTML' }
    );
  }

  /** A personal code from a chat bot: its account joins this Telegram person. */
  async redeemPersonCode(ctx, user, secret, code) {
    const derived = this.derived(user.id);
    if (!derived) {
      return ctx.reply(
        'Signing keys are not configured on this bot (NOSTR_DERIVATION_SECRET missing).'
      );
    }
    let result;
    try {
      result = await redeemHolonLink(this.db, {
        code,
        secret,
        presence: {
          scope: 'person',
          account: {
            provider: TELEGRAM_PROVIDER,
            key: derived.publicKey,
            personalHolon: String(user.id),
          },
          telegramUser: user,
        },
        // This bot founds and keeps every Telegram holon's log; an
        // unfounded personal holon is founded by its roster sync, which
        // seats the key from `linkedKeys`.
        seat: (binding, keys) =>
          seatMembers(this.db, binding.holonId, keys).catch(() => []),
        now: this.nowMs(),
      });
    } catch (err) {
      console.error('[keys] link code failed:', err);
      return ctx.reply(
        'Something went wrong linking that account. Try again in a moment.'
      );
    }
    if (!result.ok) return ctx.reply(LINK_REFUSALS[result.refused]);
    this.onLinkedKeysChanged(user.id);
    const app = SURFACE_NAMES[result.person.surface] ?? result.person.surface;
    return ctx.reply(
      result.person.alreadyLinked
        ? `That ${app} account is already linked to you.`
        : `🔗 Linked your ${app} account (<code>${toNpub(result.person.key)}</code>). From now on it counts as you on every board — unlink it any time with /key.`,
      { parse_mode: 'HTML' }
    );
  }

  /** A group code for this group's holon (its chat id), group admins only. */
  async issueGroupCode(ctx, user, secret) {
    if (!(await this.isAdmin(ctx))) {
      return ctx.reply('Only a group admin can issue a link code.');
    }
    const chatId = String(ctx.chat.id);
    const { code, record } = issueLinkCode({
      scope: 'group',
      binding: { provider: TELEGRAM_PROVIDER, chatId, holonId: chatId },
      issuedBy: this.derived(user.id)?.publicKey ?? String(user.id),
      secret,
      now: this.nowMs(),
    });
    await storeLinkCode(this.db, record);
    const minutes = Math.round((record.expiresAt - record.issuedAt) / 60000);
    const howTo = `In the WhatsApp or Signal group, a group admin mentions the bot with: /linkcode ${code} — that group then shares this group's holon. It works once, for ${minutes} minutes.`;
    let sent = false;
    try {
      await ctx.telegram?.sendMessage(
        user.id,
        `🔗 Link code for this group's holon: ${code}\n${howTo}`
      );
      sent = Boolean(ctx.telegram);
    } catch {
      sent = false;
    }
    if (sent)
      return ctx.reply(
        '🔗 I sent you a one-time link code in a private message.'
      );
    return ctx.reply(
      `🔗 One-time link code: ${code}\n${howTo} Anyone who sees this code can use it, so use it soon.`
    );
  }

  /** Unlink a key — from the button (match) or `/key unlink <key>`. */
  async unlink(ctx, input) {
    const fromButton = this.isCallback(ctx);
    const say = msg => (fromButton ? ctx.answerCbQuery(msg) : ctx.reply(msg));
    if (!this.isPrivate(ctx)) return say('Only in a private chat.');
    const user = this.user(ctx);
    if (!user) return;
    const pk = normalizePubkey(input ?? ctx.match?.[1]);
    if (!pk) return say("That doesn't look like a public key.");
    const before = await getLinkedKeys(this.db, user).catch(() => []);
    if (!before.includes(pk)) return say('That key is not linked to you.');
    await unlinkUserKey(this.db, user, pk);
    this.onLinkedKeysChanged(user.id);
    if (fromButton) {
      await ctx.answerCbQuery('Unlinked');
      return this.overview(ctx, true);
    }
    await ctx.reply(`Unlinked <code>${toNpub(pk)}</code>.`, {
      parse_mode: 'HTML',
    });
    return this.overview(ctx);
  }
}
