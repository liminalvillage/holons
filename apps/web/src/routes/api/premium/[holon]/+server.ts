// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /api/premium/<holon> — the holon's AI premium as the page shows it:
// active, until, how it is paid, and whether cards are accepted here.

import { json } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { premiumMode } from "@holons/core/premium";
import type { RequestHandler } from "./$types";
import {
  cardCheckoutReady,
  isPremiumHolonId,
  premiumOf,
} from "$lib/server/premium";

export const GET: RequestHandler = async ({ params }) => {
  const holon = params.holon;
  if (!isPremiumHolonId(holon))
    return json({ error: "Which holon?" }, { status: 400 });
  const [status, card] = await Promise.all([
    premiumOf(holon).catch(() => null),
    cardCheckoutReady(),
  ]);
  return json({
    holon,
    required: premiumMode(env.AI_PREMIUM) === "required",
    known: status !== null,
    active: status?.active ?? false,
    until: status?.active ? (status.until ?? null) : null,
    source: status?.active ? status.source : null,
    recurring: Boolean(status?.recurring),
    card,
    telegramBot: env.CHAT_TELEGRAM_BOT?.trim().replace(/^@/, "") || null,
    price: env.PREMIUM_PRICE_TEXT?.trim() || null,
  });
};
