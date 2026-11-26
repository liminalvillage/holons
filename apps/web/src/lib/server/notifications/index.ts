// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Server entry point: deliver a core NotificationEvent through the
// configured transports. Other server routes (and a future scheduler) call
// `deliverEvent`; they supply contact + preference lookups backed by
// Holosphere, core does the routing.

import {
  dispatch,
  planDeliveries,
  type DeliveryResult,
  type DigestItem,
  type NotificationEvent,
  type PlanDeps,
} from "@holons/core/notifications";
import { createTransports } from "./transports";

export interface DeliverOutcome {
  results: DeliveryResult[];
  /** Items the caller should persist with queueDigestItems(). */
  digestQueue: DigestItem[];
}

export async function deliverEvent(
  event: NotificationEvent,
  deps: PlanDeps,
  env: Record<string, string | undefined> = process.env,
): Promise<DeliverOutcome> {
  const plan = await planDeliveries(event, deps);
  const results = await dispatch(plan.deliveries, createTransports(env));
  return { results, digestQueue: plan.digestQueue };
}

export { createTransports } from "./transports";
