// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The server secret one-time link codes are MACed under (`@holons/core/sandbox`
// linkCodeId — group and person codes alike). Every bot of a deployment — the
// chat bots and the Telegram bot — computes it from the one key custody, so
// a code issued by one bot redeems on another.

import type { KeyCustody } from './custody.js';

/** Context of the link-code key (`KeyCustody.wrappingKey`). FROZEN while codes live. */
export const CHAT_LINK_CODE_CONTEXT = 'chat-link-codes';

/** The link-code secret, hex, from the deployment's custody. */
export async function chatLinkSecret(custody: Pick<KeyCustody, 'wrappingKey'>): Promise<string> {
  const key = await custody.wrappingKey(CHAT_LINK_CODE_CONTEXT);
  return Array.from(key, (b) => b.toString(16).padStart(2, '0')).join('');
}
