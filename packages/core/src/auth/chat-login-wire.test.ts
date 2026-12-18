// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import {
  CHAT_LINK_CODE_CONTEXT,
  CHAT_LOGIN_LENS,
  CHAT_LOGIN_SEAL_CONTEXT,
  chatLoginFilter,
  createSecretCustody,
  relayRecordReader,
  signerSharedCustody,
  verifyControlRequest,
} from './index.js';
import { LINK_CODES_NAMESPACE } from '../sandbox/linkCode.js';

const ID = 'ab'.repeat(32);
const D = `${LINK_CODES_NAMESPACE}/${CHAT_LOGIN_LENS}/${ID}`;

/** An event as holosphere writes it. */
function written(item: object, opts: { at: number; app?: string; d?: string; sk?: Uint8Array }) {
  return finalizeEvent(
    {
      kind: 30078,
      created_at: opts.at,
      tags: [
        ['d', opts.d ?? D],
        ['h', LINK_CODES_NAMESPACE],
        ['l', CHAT_LOGIN_LENS],
        ['n', opts.app ?? 'Holons'],
      ],
      content: JSON.stringify(item),
    },
    opts.sk ?? generateSecretKey(),
  );
}

describe('chat sign-in confirmations on the relays', () => {
  it('asks for the one record, under the app name the bots use', () => {
    expect(chatLoginFilter(ID)).toEqual({ kinds: [30078], '#d': [D], '#n': ['Holons'], limit: 20 });
    expect(chatLoginFilter(ID, 'Other')['#n']).toEqual(['Other']);
  });

  it('reads the newest signed record, as holosphere would', async () => {
    const events = [written({ id: ID, v: 1 }, { at: 100 }), written({ id: ID, v: 2 }, { at: 200 })];
    const forged = { ...written({ id: ID, v: 3 }, { at: 300 }), content: JSON.stringify({ id: ID, v: 'x' }) };
    const elsewhere = written({ id: ID, v: 4 }, { at: 400, app: 'HolonsDebug' });
    const other = written({ id: ID, v: 5 }, { at: 500, d: `${LINK_CODES_NAMESPACE}/${CHAT_LOGIN_LENS}/${'cd'.repeat(32)}` });
    let asked: unknown = null;
    const reader = relayRecordReader({
      query: async (f) => {
        asked = f;
        return [...events, forged, elsewhere, other];
      },
    });
    expect(await reader.get(LINK_CODES_NAMESPACE, CHAT_LOGIN_LENS, ID)).toEqual({ id: ID, v: 2 });
    // The same filter, with room for other authors' records beside the bot's.
    expect(asked).toEqual({ ...chatLoginFilter(ID), limit: 100 });
  });

  it('lists every signed record, newest first, so a stranger\'s cannot hide the bot\'s', async () => {
    const bot = generateSecretKey();
    const mine = written({ id: ID, mine: true }, { at: 100, sk: bot });
    const events = [
      mine,
      written({ _deleted: true }, { at: 300 }),
      written({ id: ID, junk: true }, { at: 200 }),
      { ...written({ id: ID, forged: true }, { at: 400 }), sig: '00'.repeat(64) },
    ];
    const reader = relayRecordReader({ query: async () => events });
    // The newest one alone would be the stranger's.
    expect(await reader.get(LINK_CODES_NAMESPACE, CHAT_LOGIN_LENS, ID)).toBeNull();
    expect(await reader.all(LINK_CODES_NAMESPACE, CHAT_LOGIN_LENS, ID)).toEqual([
      { id: ID, junk: true },
      { id: ID, mine: true },
    ]);
  });

  it('with the bots\' keys pinned, asks for theirs and reads nobody else\'s', async () => {
    const bot = generateSecretKey();
    const botPub = getPublicKey(bot);
    const asked: unknown[] = [];
    const reader = relayRecordReader({
      authors: [botPub.toUpperCase(), 'not a key'],
      // A relay that ignores the authors it was asked for.
      query: async (f) => (asked.push(f), [written({ id: ID, junk: true }, { at: 200 }), written({ id: ID, mine: true }, { at: 100, sk: bot })]),
    });
    expect(await reader.all(LINK_CODES_NAMESPACE, CHAT_LOGIN_LENS, ID)).toEqual([{ id: ID, mine: true }]);
    expect(await reader.get(LINK_CODES_NAMESPACE, CHAT_LOGIN_LENS, ID)).toEqual({ id: ID, mine: true });
    expect(asked[0]).toMatchObject({ authors: [botPub], limit: 100 });
  });

  it('nothing, or a deletion, is no record', async () => {
    const none = relayRecordReader({ query: async () => [] });
    expect(await none.get(LINK_CODES_NAMESPACE, CHAT_LOGIN_LENS, ID)).toBeNull();
    const gone = relayRecordReader({
      query: async () => [written({ id: ID }, { at: 1 }), written({ id: ID, _deleted: true }, { at: 2 })],
    });
    expect(await gone.get(LINK_CODES_NAMESPACE, CHAT_LOGIN_LENS, ID)).toBeNull();
  });
});

describe('keys the signer shares with its web', () => {
  const SECRET = 's'.repeat(40);
  const custody = createSecretCustody({ secret: 'derivation-secret-for-tests' });
  const signer = async (url: string, init: { headers: Record<string, string>; body: string }) => {
    const path = new URL(url).pathname;
    const v = verifyControlRequest({ secret: SECRET, method: 'POST', path, body: init.body, header: init.headers.authorization, seen: () => false });
    if (!v.ok) return { ok: false, status: 401, json: async () => ({ error: v.reason }) };
    const key = await custody.wrappingKey(JSON.parse(init.body).context);
    return { ok: true, status: 200, json: async () => ({ key: Buffer.from(key).toString('hex') }) };
  };

  it('asks the signer, signed, for the two chat keys and nothing else', async () => {
    const shared = signerSharedCustody({ url: 'http://127.0.0.1:1/', secret: SECRET, fetch: signer });
    for (const c of [CHAT_LINK_CODE_CONTEXT, CHAT_LOGIN_SEAL_CONTEXT])
      expect(await shared.wrappingKey(c)).toEqual(await custody.wrappingKey(c));
    await expect(shared.wrappingKey('holons-signer-row')).rejects.toThrow(/does not share/);
    await expect(shared.deriveKey({ provider: 'whatsapp', subject: '1@lid' })).rejects.toThrow(/signer/);
    const wrong = signerSharedCustody({ url: 'http://127.0.0.1:1', secret: 'x'.repeat(40), fetch: signer });
    await expect(wrong.wrappingKey(CHAT_LOGIN_SEAL_CONTEXT)).rejects.toThrow(/signature/);
  });
});

describe('where the bots write', () => {
  it('reads the variables the bots read, with their defaults', async () => {
    const { chatRelaysFromEnv } = await import('./index.js');
    expect(chatRelaysFromEnv({})).toEqual({ relays: ['wss://relay.holons.io', 'wss://relay.commonshub.dev'], appName: 'Holons', authors: [] });
    const bot = 'AB'.repeat(32);
    expect(chatRelaysFromEnv({ HOLOSPHERE_RELAYS: 'wss://a, wss://b', HOLONS_APP: 'X', CHAT_LOGIN_AUTHORS: ` ${bot}, nonsense` })).toEqual({
      relays: ['wss://a', 'wss://b'],
      appName: 'X',
      authors: [bot.toLowerCase()],
    });
  });
});
