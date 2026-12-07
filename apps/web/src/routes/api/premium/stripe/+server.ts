// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/premium/stripe — Stripe's webhook (events: invoice.paid,
// checkout.session.completed). The signature is checked over the raw body;
// a paid invoice that names a holon becomes a grant (lib/server/premium.ts).
// Any non-2xx makes Stripe retry, which is what a missing billing key or a
// relay hiccup should do; grants are idempotent per invoice.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { handleStripeWebhook } from "$lib/server/premium";

export const POST: RequestHandler = async ({ request }) => {
  const raw = await request.text();
  try {
    const out = await handleStripeWebhook(
      raw,
      request.headers.get("stripe-signature"),
    );
    if (out.status !== 200)
      return json({ error: out.reason }, { status: out.status });
    return json({ received: true, granted: out.granted });
  } catch (err) {
    console.error("[premium] Stripe webhook failed:", (err as Error)?.message);
    return json({ error: "could not record the payment" }, { status: 500 });
  }
};
