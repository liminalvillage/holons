// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import {
  CHAT_LOGIN_LENS,
  chatLinkSecret,
  chatLoginId,
  chatLoginSealKey,
  chatLoginText,
  chatLoginUrl,
  chatMemberSubject,
  confirmChatLogin,
  custodyFromEnv,
  normalizeChatNumber,
  openChatLogin,
  openChatLoginAmong,
  parseChatLoginCommand,
  parseSignerSubjectId,
  readChatLogin,
  startChatLogin,
  storeChatLogin,
  hasSignedIn,
  markSignedIn,
  verifyChatLoginTicket,
  type ChatLoginRecord,
} from './index.js';
import { LINK_CODES_NAMESPACE, linkCodeId } from '../sandbox/linkCode.js';

const custody = custodyFromEnv({ NOSTR_DERIVATION_SECRET: 'deployment-secret' })!;
const TICKET = 'session-jwt-secret';
const T0 = 1_800_000_000;

async function keys() {
  return { idSecret: await chatLinkSecret(custody), sealKey: await chatLoginSealKey(custody) };
}

function memoryDb() {
  const rows = new Map<string, object>();
  return {
    rows,
    async get(holon: string, lens: string, key: string) {
      return rows.get(`${holon}/${lens}/${key}`) ?? null;
    },
    async put(holon: string, lens: string, data: object) {
      rows.set(`${holon}/${lens}/${(data as { id: string }).id}`, data);
      return true;
    },
  };
}

describe('chat login codes', () => {
  it('parses the login command, with or without a slash, any case and spacing', () => {
    expect(parseChatLoginCommand('login K7QM-3XRA')).toBe('K7QM-3XRA');
    expect(parseChatLoginCommand('  /login k7qm3xra ')).toBe('K7QM-3XRA');
    expect(parseChatLoginCommand('!LOGIN k7qm 3xra')).toBe('K7QM-3XRA');
    expect(parseChatLoginCommand('login')).toBe('');
    expect(parseChatLoginCommand('login nonsense')).toBe('');
    expect(parseChatLoginCommand('please login K7QM-3XRA')).toBeNull();
    expect(parseChatLoginCommand('/linkcode K7QM-3XRA')).toBeNull();
    expect(parseChatLoginCommand(undefined)).toBeNull();
  });

  it('round-trips its own message text', () => {
    expect(parseChatLoginCommand(chatLoginText('k7qm3xra'))).toBe('K7QM-3XRA');
  });

  it('never names the record of the same link code', async () => {
    const { idSecret } = await keys();
    expect(chatLoginId('K7QM-3XRA', idSecret)).toMatch(/^[0-9a-f]{64}$/);
    expect(chatLoginId('K7QM-3XRA', idSecret)).not.toBe(linkCodeId('K7QM-3XRA', idSecret));
    expect(chatLoginId('k7qm 3xra', idSecret)).toBe(chatLoginId('K7QM-3XRA', idSecret));
  });

  it('links to the bot: WhatsApp with the text filled in, Signal to the chat', () => {
    expect(chatLoginUrl('whatsapp', '+39 333 123 4567', 'K7QM-3XRA')).toBe(
      'https://wa.me/393331234567?text=login%20K7QM-3XRA',
    );
    expect(chatLoginUrl('signal', '+393331234567', 'K7QM-3XRA')).toBe('https://signal.me/#p/+393331234567');
    expect(normalizeChatNumber('012345')).toBeNull();
    expect(normalizeChatNumber('+1 (555) 010-9999')).toBe('15550109999');
    expect(() => chatLoginUrl('whatsapp', 'nope', 'K7QM-3XRA')).toThrow();
  });
});

describe('chat login tickets', () => {
  it('binds the code id, app, expiry and return path; the code itself is not in it', async () => {
    const { idSecret } = await keys();
    const s = startChatLogin({ provider: 'whatsapp', idSecret, ticketSecret: TICKET, returnTo: '/home', now: T0 });
    expect(s.ticket).not.toContain(s.code);
    const v = verifyChatLoginTicket(s.ticket, { secret: TICKET, now: T0 + 1 });
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.ticket.id).toBe(chatLoginId(s.code, idSecret));
    expect(v.ticket.provider).toBe('whatsapp');
    expect(v.ticket.rt).toBe('/home');
    expect(s.expiresAt).toBe(v.ticket.exp);
  });

  it('refuses a foreign return path, a tampered or expired ticket', async () => {
    const { idSecret } = await keys();
    const s = startChatLogin({ provider: 'signal', idSecret, ticketSecret: TICKET, returnTo: '//evil.com', now: T0 });
    const v = verifyChatLoginTicket(s.ticket, { secret: TICKET, now: T0 });
    expect(v.ok && v.ticket.rt).toBeFalsy();
    expect(verifyChatLoginTicket(s.ticket, { secret: 'other', now: T0 })).toEqual({ ok: false, reason: 'bad-signature' });
    expect(verifyChatLoginTicket(s.ticket, { secret: TICKET, now: s.expiresAt })).toEqual({ ok: false, reason: 'expired' });
    const [body, mac] = s.ticket.split('.');
    expect(verifyChatLoginTicket(`${body}x.${mac}`, { secret: TICKET, now: T0 }).ok).toBe(false);
    expect(verifyChatLoginTicket(42, { secret: TICKET }).ok).toBe(false);
  });

  it('refuses an unknown app', async () => {
    const { idSecret } = await keys();
    expect(() => startChatLogin({ provider: 'sms' as never, idSecret, ticketSecret: TICKET })).toThrow();
  });
});

describe('chat login confirmation', () => {
  const grant = { ...chatMemberSubject('whatsapp', '1234567890@lid') };

  it('seals the sender: the relay record holds no account id, and opens to the same grant', async () => {
    const { idSecret, sealKey } = await keys();
    const s = startChatLogin({ provider: 'whatsapp', idSecret, ticketSecret: TICKET, now: T0 });
    const rec = (await confirmChatLogin({ code: s.code, idSecret, sealKey, grant, now: T0 + 5 }))!;
    expect(JSON.stringify(rec)).not.toContain('1234567890');
    const db = memoryDb();
    await storeChatLogin(db, rec);
    expect([...db.rows.keys()]).toEqual([`${LINK_CODES_NAMESPACE}/${CHAT_LOGIN_LENS}/${rec.id}`]);
    const t = verifyChatLoginTicket(s.ticket, { secret: TICKET, now: T0 + 6 });
    if (!t.ok) throw new Error('ticket');
    const opened = await openChatLogin(await readChatLogin(db, t.ticket.id), {
      id: t.ticket.id,
      provider: 'whatsapp',
      sealKey,
      now: T0 + 6,
    });
    expect(opened).toEqual({ ok: true, grant: { provider: 'whatsapp', subject: '1234567890@lid' } });
  });

  it('carries the linked Telegram person', async () => {
    const { idSecret, sealKey } = await keys();
    const rec = (await confirmChatLogin({
      code: 'K7QM-3XRA',
      idSecret,
      sealKey,
      grant: { ...grant, person: '235114395' },
      now: T0,
    }))!;
    const v = await openChatLogin(rec, { id: rec.id, provider: 'whatsapp', sealKey, now: T0 });
    expect(v.ok && v.grant.person).toBe('235114395');
  });

  it('among several records takes the one it sealed; a stranger\'s neither confirms nor spoils', async () => {
    const { idSecret, sealKey } = await keys();
    const rec = (await confirmChatLogin({ code: 'K7QM-3XRA', idSecret, sealKey, grant, now: T0 }))!;
    const opts = { id: rec.id, provider: 'whatsapp' as const, sealKey, now: T0 };
    const junk = { ...rec, sealed: '00'.repeat(40) };
    const elsewhere = (await confirmChatLogin({ code: 'K7QM-3XRA', idSecret, sealKey: new Uint8Array(32).fill(9), grant: { ...grant, subject: 'victim@lid' }, now: T0 }))!;
    const v = await openChatLoginAmong([junk, { not: 'a record' }, elsewhere, rec], opts);
    expect(v.ok && v.grant.subject).toBe(grant.subject);
    // Only strangers' records: still waiting for ours, not refused.
    expect(await openChatLoginAmong([junk, elsewhere], opts)).toEqual({ ok: false, reason: 'pending' });
    expect(await openChatLoginAmong([], opts)).toEqual({ ok: false, reason: 'pending' });
    // Ours, run out: says so. A stranger's with a past date says nothing.
    expect(await openChatLoginAmong([junk, rec], { ...opts, now: rec.expiresAt })).toEqual({ ok: false, reason: 'expired' });
    expect(await openChatLoginAmong([{ ...junk, expiresAt: T0 - 1 }], opts)).toEqual({ ok: false, reason: 'pending' });
  });

  it('is pending before the message, expires after its window', async () => {
    const { idSecret, sealKey } = await keys();
    const id = chatLoginId('K7QM-3XRA', idSecret);
    expect(await openChatLogin(null, { id, provider: 'whatsapp', sealKey })).toEqual({ ok: false, reason: 'pending' });
    const rec = (await confirmChatLogin({ code: 'K7QM-3XRA', idSecret, sealKey, grant, now: T0 }))!;
    expect(await openChatLogin(rec, { id, provider: 'whatsapp', sealKey, now: rec.expiresAt })).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('refuses forged, tampered and replayed records', async () => {
    const { idSecret, sealKey } = await keys();
    const rec = (await confirmChatLogin({ code: 'K7QM-3XRA', idSecret, sealKey, grant, now: T0 }))!;
    const open = (r: unknown, id = rec.id, provider: 'whatsapp' | 'signal' = 'whatsapp') =>
      openChatLogin(r, { id, provider, sealKey, now: T0 + 1 });
    const invalid = { ok: false, reason: 'invalid' };

    // Sealed by another deployment's custody: forged.
    const other = custodyFromEnv({ NOSTR_DERIVATION_SECRET: 'attacker' })!;
    const forged = (await confirmChatLogin({
      code: 'K7QM-3XRA',
      idSecret,
      sealKey: await chatLoginSealKey(other),
      grant: { provider: 'whatsapp', subject: 'victim@lid' },
      now: T0,
    }))!;
    expect(await open(forged)).toEqual(invalid);

    // A genuine seal moved under another code's id.
    const otherId = chatLoginId('ABCD-EFGH', idSecret);
    expect(await open({ ...rec, id: otherId }, otherId)).toEqual(invalid);
    // Its window stretched.
    expect(await open({ ...rec, expiresAt: rec.expiresAt + 3600 })).toEqual(invalid);
    // Asked for on the other app.
    expect(await open(rec, rec.id, 'signal')).toEqual(invalid);
    // A flipped ciphertext byte.
    const flipped = rec.sealed.slice(0, -2) + (rec.sealed.endsWith('00') ? '01' : '00');
    expect(await open({ ...rec, sealed: flipped } satisfies ChatLoginRecord)).toEqual(invalid);
    // Junk.
    expect(await open({ id: rec.id })).toEqual(invalid);
  });

  it('makes no record for an unusable code', async () => {
    const { idSecret, sealKey } = await keys();
    expect(await confirmChatLogin({ code: 'nope', idSecret, sealKey, grant })).toBeNull();
  });
});

describe('chat accounts as custodial subjects', () => {
  it('derive the same key the bot uses for that account in its groups', async () => {
    const asMember = await custody.deriveKey(chatMemberSubject('signal', 'ABC-ACI'));
    const asLogin = await custody.deriveKey({ provider: 'signal', subject: 'abc-aci' });
    expect(asLogin.publicKey).toBe(asMember.publicKey);
  });

  it('parse as signer subject rows', () => {
    expect(parseSignerSubjectId('whatsapp:1@lid')).toEqual({ provider: 'whatsapp', subject: '1@lid' });
  });
});

describe('signed-in marks', () => {
  const PK = 'a'.repeat(64);

  it('are found by key under the shared secret, and do not name the key', async () => {
    const db = memoryDb();
    expect(await hasSignedIn(db, 's', PK)).toBe(false);
    await markSignedIn(db, 's', PK);
    expect(await hasSignedIn(db, 's', PK.toUpperCase())).toBe(true);
    expect(await hasSignedIn(db, 's', 'b'.repeat(64))).toBe(false);
    expect(await hasSignedIn(db, 'other', PK)).toBe(false);
    expect(JSON.stringify([...db.rows])).not.toContain(PK);
  });

  it('a failed read or a bad key is "no"', async () => {
    const down = { get: async () => { throw new Error('offline'); } };
    expect(await hasSignedIn(down as never, 's', PK)).toBe(false);
    expect(await hasSignedIn(memoryDb(), 's', '12345@lid')).toBe(false);
  });
});
