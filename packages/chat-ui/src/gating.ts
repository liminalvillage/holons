// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * When a chat bot speaks (pure). In a group it answers only when addressed —
 * @mentioned or replied to — unless mentions are switched off. In direct
 * messages it answers only its operators. Transport manners, not domain
 * meaning; what "addressed" means is each transport's (it knows its ids).
 */

export function shouldRespondInGroup(input: {
  addressed: boolean;
  requireMention: boolean;
  fromMe: boolean;
}): boolean {
  if (input.fromMe) return false;
  return input.addressed || !input.requireMention;
}

/** Direct messages: only operators, matched on any of the sender's ids. */
export function isDirectMessageAllowed(
  senderIds: string[],
  admins: ReadonlySet<string>
): boolean {
  return senderIds.some(id => admins.has(id));
}
