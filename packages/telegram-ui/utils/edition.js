// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Business-edition vocabulary for the Telegram bot. The edition is
// deployment-wide (HOLONS_EDITION=org): outgoing message text/captions are
// rewritten into the business term pack at the Telegram API boundary, so no
// handler needs to know about editions. Community (default) is a no-op.
import { resolveEdition } from '@holons/core/edition';
import { localize, packForEdition } from '@holons/core/vocabulary';

const TEXT_METHODS = new Set([
  'sendMessage',
  'editMessageText',
  'sendPhoto',
  'sendDocument',
  'sendVideo',
  'sendAnimation',
  'editMessageCaption',
  'sendPoll',
]);

/** Rewrite the user-visible text fields of a Bot API payload. */
export function localizePayload(payload, pack) {
  if (!payload || typeof payload !== 'object') return payload;
  const next = { ...payload };
  for (const k of ['text', 'caption', 'question']) {
    if (typeof next[k] === 'string') next[k] = localize(next[k], pack);
  }
  return next;
}

/**
 * Wrap `telegram.callApi` so outgoing text is localized for the edition.
 * Returns true when the wrapper was installed (org), false for community.
 */
export function installEditionVocabulary(telegram, env = process.env) {
  const edition = resolveEdition({ envDefault: env.HOLONS_EDITION });
  if (edition === 'community') return false;
  const pack = packForEdition(edition);
  const original = telegram.callApi.bind(telegram);
  telegram.callApi = (method, payload, ...rest) =>
    original(
      method,
      TEXT_METHODS.has(method) ? localizePayload(payload, pack) : payload,
      ...rest,
    );
  return true;
}
