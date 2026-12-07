// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The AI premium gate for a bot process: the billing key from the
 * deployment's custody (so operators can comp from this bot), the checker
 * over the bot's holosphere, the links where a group subscribes.
 */
import { custodyFromEnv, type EnvLike } from '@holons/core/auth';
import {
  billingAuthorities,
  billingSigner,
  createPremiumChecker,
} from '@holons/core/premium';
import type { HoloSphere } from 'holosphere';
import { createPremiumGate, type PremiumGate } from '../premium.js';
import type { Log } from '../types.js';
import type { ChatConfig } from './chatConfig.js';

export async function createBotPremiumGate(input: {
  hs: HoloSphere;
  chat: Pick<
    ChatConfig,
    'premium' | 'premiumPrice' | 'premiumWebUrl' | 'telegramBot'
  >;
  /** Fallback web base for the card checkout page. */
  dashboardUrl?: string | null;
  env?: EnvLike;
  log?: Log;
}): Promise<PremiumGate> {
  const env = input.env ?? (process.env as EnvLike);
  const custody = custodyFromEnv(env);
  const authorities = await billingAuthorities(custody, env);
  const signer = custody ? await billingSigner(custody) : null;
  if (input.chat.premium === 'required' && !authorities.length)
    input.log?.warn(
      'AI_PREMIUM=required but no billing key (NOSTR_DERIVATION_SECRET or PREMIUM_AUTHORITIES): no group can have premium'
    );
  return createPremiumGate({
    checker: createPremiumChecker(input.hs, {
      mode: input.chat.premium,
      authorities,
    }),
    telegramBot: input.chat.telegramBot,
    webUrl: input.chat.premiumWebUrl ?? input.dashboardUrl ?? null,
    priceText: input.chat.premiumPrice,
    hs: input.hs,
    billingSigner: signer,
    authorities,
  });
}
