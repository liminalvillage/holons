// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The AI premium gate every chat bot asks before an agent turn (the rule is
 * `@holons/core/premium`; this is its chat manners): whether the group's
 * holon may talk to the assistant in plain words, what to say when it may
 * not (where to subscribe), and the operator's comp / revoke.
 *
 * Telegram (Stars) and the web (Stripe) are where people pay; the WhatsApp
 * and Signal bots link there.
 */
import {
  daysLeft,
  grantPremiumDays,
  revokePremium,
  type PremiumChecker,
  type PremiumStatus,
} from '@holons/core/premium';
import type { NostrSigner } from '@holons/core/holosphere';
import type { HoloSphere } from 'holosphere';

export interface PremiumGate {
  /** May the assistant answer plain language in this holon? */
  allowed(holonId: string): Promise<boolean>;
  /** The reply to a request in a group without premium. */
  offer(holonId: string): string;
  /** `/premium`: the holon's premium and where to subscribe. */
  describe(holonId: string): Promise<string>;
  /** Operator: comp the holon (`days` null = no end). Null when this process cannot grant. */
  grant?(
    holonId: string,
    days: number | null,
    by: string
  ): Promise<PremiumStatus>;
  /** Operator: end the holon's premium now. */
  revoke?(holonId: string, by: string): Promise<number>;
}

export interface PremiumGateOptions {
  checker: PremiumChecker;
  /** The Telegram bot's username (no @): Stars subscriptions open there. */
  telegramBot?: string | null;
  /** The web app's base URL: `<base>/<holon>/premium` is the Stripe checkout page. */
  webUrl?: string | null;
  /** Price as people should read it ("250 Stars or €5 a month"). */
  priceText?: string | null;
  /** Grants (operator comps) need the billing key and the holosphere. */
  hs?: HoloSphere;
  billingSigner?: NostrSigner | null;
  authorities?: readonly string[];
  now?: () => number;
}

/** Telegram's deep-link start parameter: [A-Za-z0-9_-], at most 64. */
export function premiumStartParam(holonId: string): string | null {
  const p = `premium_${holonId}`;
  return /^[A-Za-z0-9_-]{1,64}$/.test(p) ? p : null;
}

/** Where a group can subscribe: the Telegram deep link and the web page. */
export function premiumLinks(
  holonId: string,
  opts: { telegramBot?: string | null; webUrl?: string | null }
): string[] {
  const out: string[] = [];
  const bot = opts.telegramBot?.replace(/^@/, '').trim();
  const start = premiumStartParam(holonId);
  if (bot && start)
    out.push(`Telegram (Stars): https://t.me/${bot}?start=${start}`);
  const web = opts.webUrl?.replace(/\/+$/, '').trim();
  if (web) out.push(`Card: ${web}/${encodeURIComponent(holonId)}/premium`);
  return out;
}

function fmtDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function createPremiumGate(opts: PremiumGateOptions): PremiumGate {
  const now = opts.now ?? Date.now;
  const links = (holonId: string) => premiumLinks(holonId, opts);
  const price = opts.priceText?.trim() ? ` (${opts.priceText.trim()})` : '';
  const gate: PremiumGate = {
    allowed: holonId => opts.checker.allowed(holonId),
    offer(holonId) {
      const where = links(holonId);
      return (
        `Talking to me in plain words is part of AI premium${price}, and this group does not have it yet. ` +
        'Commands like /help keep working.' +
        (where.length
          ? `\nSubscribe for this group:\n${where.join('\n')}`
          : '\nAsk the bot operator to turn it on.')
      );
    },
    async describe(holonId) {
      if (opts.checker.mode === 'off')
        return 'AI premium is not required on this deployment: mention me and ask in plain words.';
      let status: PremiumStatus;
      try {
        status = await opts.checker.status(holonId);
      } catch {
        return 'I cannot read this group’s premium right now. Try again in a minute.';
      }
      if (status.active) {
        const left = daysLeft(status, now());
        const until =
          status.until === null || status.until === undefined
            ? 'with no end date'
            : `until ${fmtDate(status.until)} (${left} day${left === 1 ? '' : 's'} left${status.recurring ? ', renews automatically' : ''})`;
        const where = links(holonId);
        return (
          `This group has AI premium ${until}. Mention me or reply to me and ask in plain words.` +
          (where.length && status.until
            ? `\nTo extend it:\n${where.join('\n')}`
            : '')
        );
      }
      return gate.offer(holonId);
    },
  };
  if (opts.hs && opts.billingSigner) {
    const signer = opts.billingSigner;
    const hs = opts.hs;
    const authorities = opts.authorities?.length
      ? opts.authorities
      : [signer.pubkey];
    gate.grant = async (holonId, days, by) => {
      const at = now();
      await grantPremiumDays(
        hs,
        {
          holon: holonId,
          source: 'comp',
          ref: `comp:${at}`,
          days,
          by,
          now: at,
        },
        { signer, authorities }
      );
      opts.checker.invalidate();
      return opts.checker.status(holonId);
    };
    gate.revoke = async (holonId, by) => {
      const n = await revokePremium(hs, holonId, {
        signer,
        authorities,
        by,
        now: now(),
      });
      opts.checker.invalidate();
      return n;
    };
  }
  return gate;
}
