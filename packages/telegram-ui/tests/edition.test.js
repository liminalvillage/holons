// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import { installEditionVocabulary, localizePayload } from '../utils/edition.js';

function fakeTelegram() {
  const calls = [];
  return {
    calls,
    callApi: async (method, payload) => calls.push([method, payload]),
  };
}

describe('bot edition vocabulary', () => {
  it('community installs nothing', () => {
    const tg = fakeTelegram();
    const original = tg.callApi;
    expect(installEditionVocabulary(tg, {})).toBe(false);
    expect(tg.callApi).toBe(original);
  });

  it('org rewrites outgoing text, keeps commands', async () => {
    const tg = fakeTelegram();
    expect(installEditionVocabulary(tg, { HOLONS_EDITION: 'org' })).toBe(true);
    await tg.callApi('sendMessage', {
      chat_id: 1,
      text: 'New quest in your holon. /quests',
    });
    await tg.callApi('getMe', { text: 'quest' });
    expect(tg.calls[0][1].text).toBe('New task in your organization. /quests');
    expect(tg.calls[1][1].text).toBe('quest');
  });

  it('localizePayload ignores non-objects', () => {
    expect(localizePayload(undefined, 'business')).toBeUndefined();
  });
});
