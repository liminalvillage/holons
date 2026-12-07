// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

/**
 * @fileoverview AI premium on Telegram: where a holon subscribes with
 * Telegram Stars, and the gate the assistant (AIChat.ts) asks. The rule and
 * the grant log are `@holons/core/premium`; the gate's manners are
 * `@holons/chat-ui` (shared with the WhatsApp and Signal bots, which send
 * their groups here to pay).
 *
 *   • /premium in a group → the group's premium, a Subscribe button (a
 *     Stars subscription invoice link, 30 days, PREMIUM_STARS stars) and the
 *     card page on the web (Stripe).
 *   • /start premium_<holon> in a private chat → the same for any holon (the
 *     link the WhatsApp and Signal bots give).
 *   • pre_checkout_query → only our own payload is accepted.
 *   • successful_payment (first payment and every renewal) → a grant signed
 *     by the billing key; the group hears who subscribed it.
 *
 * Payments need the billing key (NOSTR_DERIVATION_SECRET); without it the
 * Subscribe button is not offered.
 *
 * @module src/Premium
 */

import type { Telegraf } from 'telegraf';
import { Markup } from 'telegraf';
import { createPremiumGate, type PremiumGate } from '@holons/chat-ui/premium';
import {
  STARS_CURRENCY,
  STARS_SUBSCRIPTION_PERIOD,
  billingAuthorities,
  billingSigner,
  createPremiumChecker,
  grantPremiumDays,
  premiumMode,
  starsGrant,
  starsPayload,
  parseStarsPayload,
  type PremiumChecker,
  type StarsPayment,
} from '@holons/core/premium';
import type { NostrSigner } from '@holons/core/holosphere';
import { botKeys } from './custody.js';

/** Default price of one month, in Stars (PREMIUM_STARS). */
export const DEFAULT_PREMIUM_STARS = 250;

type Ctx = any; // Telegraf's context, loosely: this module reads a few fields.

export interface PremiumOptions {
  env?: NodeJS.ProcessEnv;
  /** Test seam: a ready checker and billing signer. */
  checker?: PremiumChecker;
  signer?: NostrSigner | null;
  authorities?: string[];
  now?: () => number;
}

export default class Premium {
  readonly bot: Telegraf;
  readonly db: any;
  gate!: PremiumGate;
  checker!: PremiumChecker;
  private signer: NostrSigner | null = null;
  private authorities: string[] = [];
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;
  /** holon → invoice link (Telegram keeps them valid; one per holon is enough). */
  private readonly links = new Map<string, string>();

  constructor(
    bot: Telegraf,
    db: any,
    private readonly options: PremiumOptions = {}
  ) {
    this.bot = bot;
    this.db = db;
    this.env = options.env ?? process.env;
    this.now = options.now ?? Date.now;
  }

  /** Stars per month (PREMIUM_STARS, a whole number ≥ 1). */
  get stars(): number {
    const n = Number(this.env.PREMIUM_STARS);
    return Number.isInteger(n) && n >= 1 ? n : DEFAULT_PREMIUM_STARS;
  }

  /** Where the card checkout lives: PREMIUM_WEB_URL, else the dashboard. */
  get webUrl(): string | null {
    return (
      this.env.PREMIUM_WEB_URL?.trim() ||
      this.env.DASHBOARD_ADDRESS?.trim() ||
      'https://dashboard.holons.io'
    );
  }

  /** Can this process take payments (it holds the billing key)? */
  get canSell(): boolean {
    return Boolean(this.signer);
  }

  async init(): Promise<this> {
    const custody = botKeys()?.custody ?? null;
    this.authorities =
      this.options.authorities ??
      (await billingAuthorities(custody, this.env as Record<string, string>));
    this.signer =
      this.options.signer !== undefined
        ? this.options.signer
        : custody
          ? await billingSigner(custody)
          : null;
    this.checker =
      this.options.checker ??
      createPremiumChecker(this.db, {
        mode: premiumMode(this.env.AI_PREMIUM),
        authorities: this.authorities,
      });
    this.gate = createPremiumGate({
      checker: this.checker,
      // The Stars button replaces the t.me link here.
      telegramBot: null,
      webUrl: this.webUrl,
      priceText:
        this.env.PREMIUM_PRICE_TEXT?.trim() || `${this.stars} Stars a month`,
      hs: this.db,
      billingSigner: this.signer,
      authorities: this.authorities,
      now: this.now,
    });
    this.register();
    return this;
  }

  private register(): void {
    const bot = this.bot as any;
    bot.command('premium', (ctx: Ctx) => this.onCommand(ctx));
    bot.on('pre_checkout_query', (ctx: Ctx) => this.onPreCheckout(ctx));
    bot.on('message', (ctx: Ctx, next: () => Promise<void>) =>
      ctx.message?.successful_payment ? this.onPaid(ctx) : next()
    );
  }

  /** A Stars subscription invoice link for `holon` (cached), or null when we cannot sell. */
  async invoiceLink(holon: string, name?: string): Promise<string | null> {
    if (!this.canSell) return null;
    const hit = this.links.get(holon);
    if (hit) return hit;
    try {
      const link: string = await (this.bot.telegram as any).callApi(
        'createInvoiceLink',
        {
          title: 'Holons AI premium',
          description:
            `Talk to the Holons assistant in plain words${name ? ` in ${name}` : ''} — 30 days, renews monthly. Cancel any time in Telegram.`.slice(
              0,
              255
            ),
          payload: starsPayload(holon),
          currency: STARS_CURRENCY,
          prices: [{ label: 'AI premium, 30 days', amount: this.stars }],
          subscription_period: STARS_SUBSCRIPTION_PERIOD,
        }
      );
      this.links.set(holon, link);
      return link;
    } catch (err) {
      console.warn(
        '[premium] createInvoiceLink failed:',
        (err as Error)?.message
      );
      return null;
    }
  }

  /** The buttons that buy premium for `holon`: Stars, and the card page. */
  async buttons(holon: string, name?: string): Promise<any> {
    const rows: any[] = [];
    const stars = await this.invoiceLink(holon, name);
    if (stars)
      rows.push([
        Markup.button.url(`⭐ Subscribe — ${this.stars} Stars/month`, stars),
      ]);
    const web = this.webUrl?.replace(/\/+$/, '');
    if (web)
      rows.push([
        Markup.button.url(
          '💳 Pay by card',
          `${web}/${encodeURIComponent(holon)}/premium`
        ),
      ]);
    return rows.length ? Markup.inlineKeyboard(rows) : undefined;
  }

  /** What to answer a request for the assistant in a group without premium. */
  async offer(ctx: Ctx, holon: string): Promise<void> {
    const extra = await this.buttons(holon, ctx.chat?.title);
    await ctx.reply(
      `Talking to me in plain words is part of AI premium (${this.stars} Stars a month), and this group does not have it yet. Commands keep working.`,
      { reply_to_message_id: ctx.message?.message_id, ...(extra ?? {}) }
    );
  }

  private async onCommand(ctx: Ctx): Promise<void> {
    if (ctx.chat?.type === 'private') {
      await ctx.reply(
        'Premium is per group: send /premium in the group, or open the Subscribe link its bot gave you.'
      );
      return;
    }
    const holon = String(ctx.chat.id);
    await this.describe(ctx, holon, ctx.chat?.title);
  }

  /** `/start premium_<holon>` in a private chat (Settings' /start delegates here). */
  async startDeepLink(ctx: Ctx, holon: string): Promise<void> {
    await this.describe(ctx, holon, undefined);
  }

  private async describe(
    ctx: Ctx,
    holon: string,
    name?: string
  ): Promise<void> {
    const text = await this.gate.describe(holon);
    const status =
      this.checker.mode === 'off'
        ? null
        : await this.checker.status(holon).catch(() => null);
    const extra =
      status && (!status.active || status.until)
        ? await this.buttons(holon, name)
        : undefined;
    await ctx.reply(text, extra ?? {});
  }

  private async onPreCheckout(ctx: Ctx): Promise<void> {
    const q = ctx.preCheckoutQuery ?? ctx.update?.pre_checkout_query;
    const ok =
      q?.currency === STARS_CURRENCY &&
      parseStarsPayload(q?.invoice_payload) !== null &&
      this.canSell;
    await ctx
      .answerPreCheckoutQuery(
        ok,
        ok
          ? undefined
          : 'This invoice is no longer valid. Ask for a new one with /premium.'
      )
      .catch((err: Error) =>
        console.warn('[premium] answerPreCheckoutQuery failed:', err?.message)
      );
  }

  private async onPaid(ctx: Ctx): Promise<void> {
    const payment = ctx.message.successful_payment as StarsPayment;
    const input = starsGrant(payment, this.now());
    if (!input) return; // another invoice: not ours
    if (!this.signer) {
      console.error(
        '[premium] a Stars payment arrived but this bot has no billing key',
        {
          charge: payment.telegram_payment_charge_id,
        }
      );
      await ctx.reply(
        'Thank you — your payment arrived, but I could not record it. The operator has been notified.'
      );
      return;
    }
    try {
      const { grant } = await grantPremiumDays(this.db, input, {
        signer: this.signer,
        authorities: this.authorities,
      });
      this.checker.invalidate();
      const until = grant.until
        ? new Date(grant.until).toISOString().slice(0, 10)
        : 'with no end date';
      await ctx.reply(
        `Thank you! AI premium is on until ${until}. Mention me in the group, or reply to me, and ask in plain words.`
      );
      // Tell the group, when the holon is a Telegram chat this bot is in.
      if (/^-\d+$/.test(input.holon)) {
        const who = ctx.from?.first_name
          ? `${ctx.from.first_name} subscribed`
          : 'Someone subscribed';
        await this.bot.telegram
          .sendMessage(
            input.holon,
            `⭐ ${who} this group to AI premium (until ${until}). Mention me and ask in plain words.`
          )
          .catch(() => {});
      }
    } catch (err) {
      console.error('[premium] could not record a Stars payment', {
        charge: payment.telegram_payment_charge_id,
        error: (err as Error)?.message,
      });
      await ctx.reply(
        'Thank you — your payment arrived, but I could not record it. The operator has been notified and will turn premium on by hand.'
      );
    }
  }
}
