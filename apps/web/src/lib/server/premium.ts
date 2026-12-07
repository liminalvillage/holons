// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// AI premium on the web (@holons/core/premium): the card checkout (Stripe)
// and the webhook that turns a paid invoice into a grant signed by the
// billing key — the same key the bots derive from this deployment's custody,
// so a grant written here opens the assistant on Telegram, WhatsApp and
// Signal. Stripe is spoken to over its REST API (no SDK); the meaning of an
// event is core's (`stripeGrant`).
//
//   STRIPE_SECRET_KEY       sk_… (server only)
//   STRIPE_WEBHOOK_SECRET   whsec_… of the endpoint /api/premium/stripe
//   STRIPE_PREMIUM_PRICE    price_… — a recurring monthly price

import { env } from "$env/dynamic/private";
import type { HoloSphere } from "holosphere";
import { createHoloSphere, resolveEnforce } from "@holons/core/holosphere";
import { tenantFactoryOptions } from "@holons/core/tenant";
import {
  billingAuthorities,
  billingSigner,
  grantPremiumDays,
  readPremium,
  stripeCheckoutForm,
  stripeGrant,
  verifyStripeSignature,
  type PremiumStatus,
} from "@holons/core/premium";
import type { NostrSigner } from "@holons/core/holosphere";
import { withEdition } from "$lib/editionEnv";
import { resolveFeedAppName } from "$lib/server/feedEnv";
import { authContext } from "$lib/server/auth/context";

const STRIPE_API = "https://api.stripe.com/v1";

let hs: HoloSphere | null = null;

/** A relay-backed instance on this deployment's namespace (memory store: the relays are the record). */
function premiumHoloSphere(): HoloSphere {
  hs ??= createHoloSphere({
    appName: resolveFeedAppName(env),
    ...tenantFactoryOptions({ env: withEdition(env) }),
    store: { adapter: "memory" },
    enforce: resolveEnforce(env.HOLOSPHERE_ENFORCE),
    ledger: false,
    rosterMirror: false,
  });
  return hs;
}

let keys: Promise<{
  signer: NostrSigner | null;
  authorities: string[];
}> | null = null;

function billing() {
  keys ??= (async () => {
    const custody = authContext().custody;
    return {
      signer: custody ? await billingSigner(custody) : null,
      authorities: await billingAuthorities(
        custody,
        env as Record<string, string | undefined>,
      ),
    };
  })();
  return keys;
}

/** Is card checkout configured (key + recurring price + billing key)? */
export async function cardCheckoutReady(): Promise<boolean> {
  return Boolean(
    env.STRIPE_SECRET_KEY?.trim() &&
    env.STRIPE_PREMIUM_PRICE?.trim() &&
    (await billing()).signer,
  );
}

/** A holon's premium, read from the relays. */
export async function premiumOf(holon: string): Promise<PremiumStatus> {
  const { authorities } = await billing();
  return readPremium(premiumHoloSphere(), holon, authorities);
}

/** A holon id the checkout accepts (the bots' and the web's id shapes). */
export function isPremiumHolonId(holon: string): boolean {
  return /^[A-Za-z0-9_\-:.]{1,120}$/.test(holon);
}

/** Open a Stripe Checkout Session for `holon`; returns the page to send the person to. */
export async function createCardCheckout(
  holon: string,
  origin: string,
): Promise<string> {
  const key = env.STRIPE_SECRET_KEY?.trim();
  const price = env.STRIPE_PREMIUM_PRICE?.trim();
  if (!key || !price) throw new Error("card checkout is not configured");
  const back = `${origin}/${encodeURIComponent(holon)}/premium`;
  const res = await fetch(`${STRIPE_API}/checkout/sessions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: stripeCheckoutForm({
      holon,
      priceId: price,
      successUrl: `${back}?paid=1`,
      cancelUrl: back,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as {
    url?: string;
    error?: { message?: string };
  };
  if (!res.ok || !body.url)
    throw new Error(body.error?.message ?? `Stripe answered ${res.status}`);
  return body.url;
}

export type WebhookOutcome =
  | { status: 400; reason: string }
  | { status: 500; reason: string }
  | { status: 200; granted: boolean; holon?: string; duplicate?: boolean };

/** One Stripe webhook delivery: verify, map (core), grant. Stripe retries anything but 2xx. */
export async function handleStripeWebhook(
  raw: string,
  signature: string | null,
): Promise<WebhookOutcome> {
  const secret = env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret) return { status: 500, reason: "webhook secret not configured" };
  if (!verifyStripeSignature(raw, signature, secret))
    return { status: 400, reason: "bad signature" };
  let event: unknown;
  try {
    event = JSON.parse(raw);
  } catch {
    return { status: 400, reason: "bad json" };
  }
  const input = stripeGrant(event);
  if (!input || !isPremiumHolonId(input.holon))
    return { status: 200, granted: false };
  const { signer, authorities } = await billing();
  if (!signer)
    return { status: 500, reason: "no billing key (NOSTR_DERIVATION_SECRET)" };
  const { duplicate } = await grantPremiumDays(premiumHoloSphere(), input, {
    signer,
    authorities,
  });
  return { status: 200, granted: true, holon: input.holon, duplicate };
}
