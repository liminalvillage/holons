// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure';
import { v2 as nip44 } from 'nostr-tools/nip44';
import {
  createSecretCustody,
  deriveTelegramNostrKey,
  parseBunkerUrl,
  verifyKeyRotationProof,
  withRotation,
} from '@holons/core/auth';
import { createSignerService } from './service.js';
import { createMemoryStore, verifyAuditChain } from './store.js';
import { importDerivedSubjects, parseSubjectList } from './migrate.js';

const DERIVATION_SECRET = 'legacy-derivation-secret-for-tests';
const kek = () => withRotation(createSecretCustody({ secret: 'kek-for-tests', keyId: 'kek:test' }));

function setup(extra: Partial<Parameters<typeof createSignerService>[0]> = {}) {
  let t = Date.UTC(2026, 10, 1);
  const store = createMemoryStore();
  const service = createSignerService({
    store,
    custody: kek(),
    bunkerSecretKey: generateSecretKey(),
    relays: ['ws://127.0.0.1:1'],
    now: () => t,
    ...extra,
  });
  return { service, store, tick: (ms: number) => (t += ms) };
}

let n = 0;
const rpc = (method: string, params: string[] = []) => ({ id: `r${++n}`, method, params });

async function connected(service: ReturnType<typeof setup>['service'], subject: string, role?: 'viewer' | 'member') {
  const client = generateSecretKey();
  const clientPk = getPublicKey(client);
  const auth = await service.authorize({ subject, clientPubkey: clientPk, role });
  const bp = parseBunkerUrl(auth.bunker)!;
  expect(bp.pubkey).toBe(service.bunkerPubkey);
  expect((await service.handle(clientPk, rpc('connect', [bp.pubkey, bp.secret!])))?.result).toBe('ack');
  return { client, clientPk, auth, bp };
}

describe('signer service', () => {
  it('gives a new subject a random key and lets an authorized client sign as it', async () => {
    const { service, store } = setup();
    const { clientPk, auth } = await connected(service, 'email:ann@acme.coop');
    expect((await service.handle(clientPk, rpc('get_public_key')))?.result).toBe(auth.pubkey);
    expect((await service.handle(clientPk, rpc('ping')))?.result).toBe('pong');
    const res = await service.handle(clientPk, rpc('sign_event', [JSON.stringify({ kind: 30078, created_at: 1, tags: [['d', 'x']], content: '{}' })]));
    const ev = JSON.parse(res!.result!);
    expect(ev.pubkey).toBe(auth.pubkey);
    expect(verifyEvent(ev)).toBe(true);
    // The audit records the signature without content.
    const log = await store.readAudit({ subject: 'email:ann@acme.coop' });
    const signed = log.find((e) => e.method === 'sign_event')!;
    expect(signed).toMatchObject({ client: clientPk, kind: 30078, eventId: ev.id, outcome: 'ok' });
    expect(JSON.stringify(log)).not.toContain('"{}"');
    expect(verifyAuditChain(await store.readAudit())).toBe(-1);
    expect((await store.getSubject('email:ann@acme.coop'))!.origin).toBe('random');
  });

  it('enforces the single-use secret, connect-first and unknown clients', async () => {
    const { service } = setup();
    const stranger = getPublicKey(generateSecretKey());
    expect((await service.handle(stranger, rpc('get_public_key')))?.error).toBe('unauthorized client');
    const clientPk = getPublicKey(generateSecretKey());
    const auth = await service.authorize({ subject: 'email:b@acme.coop', clientPubkey: clientPk });
    const bp = parseBunkerUrl(auth.bunker)!;
    expect((await service.handle(clientPk, rpc('get_public_key')))?.error).toBe('not connected');
    expect((await service.handle(clientPk, rpc('connect', [bp.pubkey, 'wrong'])))?.error).toBe('invalid secret');
    expect((await service.handle(clientPk, rpc('connect', [bp.pubkey, bp.secret!])))?.result).toBe('ack');
    expect((await service.handle(clientPk, rpc('connect', [bp.pubkey, bp.secret!])))?.error).toBe('secret already used');
    expect(await service.handle(clientPk, { nope: true })).toBeNull();
    // A client key belongs to one subject only.
    await expect(service.authorize({ subject: 'email:c@acme.coop', clientPubkey: clientPk })).rejects.toThrow(/another subject/);
    await expect(service.authorize({ subject: 'nostr:abc', clientPubkey: clientPk })).rejects.toThrow(/subject/);
  });

  it('applies the kind policy per role, refuses nip04 and rate-limits', async () => {
    const { service } = setup({ policy: { perClientPerMinute: 3 } });
    const viewer = await connected(service, 'email:v@acme.coop', 'viewer');
    const sign = (pk: string, kind: number) => service.handle(pk, rpc('sign_event', [JSON.stringify({ kind, created_at: 1, tags: [], content: '' })]));
    expect((await sign(viewer.clientPk, 1808))?.error).toMatch(/kind 1808 not allowed for viewer/);
    expect((await sign(viewer.clientPk, 1))?.error).toMatch(/not allowed/);
    expect((await sign(viewer.clientPk, 22242))?.result).toBeTruthy();
    expect((await service.handle(viewer.clientPk, rpc('nip04_encrypt', [viewer.auth.pubkey, 'x'])))?.error).toMatch(/nip04/);
    expect((await service.handle(viewer.clientPk, rpc('sign_event', [JSON.stringify({ kind: 0, created_at: 1, tags: [], content: '', pubkey: 'ff'.repeat(32) })])))?.error).toBe('pubkey mismatch');
    expect((await sign(viewer.clientPk, 0))?.result).toBeTruthy();
    expect((await sign(viewer.clientPk, 0))?.result).toBeTruthy();
    expect((await sign(viewer.clientPk, 0))?.error).toBe('rate limited');
  });

  it('does NIP-44 as the user (self and peer), byte-compatible with the key', async () => {
    const { service } = setup({ importFrom: createSecretCustody({ secret: DERIVATION_SECRET }) });
    const { clientPk, auth } = await connected(service, 'telegram:42');
    const legacy = deriveTelegramNostrKey(42, DERIVATION_SECRET);
    expect(auth.pubkey).toBe(legacy.publicKey); // lazy import keeps the npub
    const peerSk = generateSecretKey();
    const ct = (await service.handle(clientPk, rpc('nip44_encrypt', [getPublicKey(peerSk), 'hello'])))!.result!;
    expect(nip44.decrypt(ct, nip44.utils.getConversationKey(peerSk, auth.pubkey))).toBe('hello');
    const back = nip44.encrypt('hi', nip44.utils.getConversationKey(peerSk, auth.pubkey));
    expect((await service.handle(clientPk, rpc('nip44_decrypt', [getPublicKey(peerSk), back])))?.result).toBe('hi');
    expect((await service.handle(clientPk, rpc('nip44_decrypt', [getPublicKey(peerSk), 'garbage'])))?.error).toBe('nip44_decrypt failed');
  });

  it('revokes one client, all clients, on logout, on expiry and on suspension', async () => {
    const { service, tick } = setup();
    const s = 'oidc:https://login.example|u1';
    const a = await connected(service, s);
    const b = await connected(service, s);
    expect(await service.revoke({ subject: 'email:other@x.y', clientPubkey: a.clientPk })).toEqual({ revoked: 0 });
    expect(await service.revoke({ subject: s, clientPubkey: a.clientPk })).toEqual({ revoked: 1 });
    expect((await service.handle(a.clientPk, rpc('ping')))?.error).toBe('client revoked');
    expect((await service.handle(b.clientPk, rpc('ping')))?.result).toBe('pong');
    expect((await service.handle(b.clientPk, rpc('logout')))?.result).toBe('ack');
    expect((await service.handle(b.clientPk, rpc('ping')))?.error).toBe('client revoked');

    const c = await connected(service, s);
    const d = await connected(service, s);
    expect(await service.revoke({ subject: s, all: true })).toEqual({ revoked: 2 });
    expect((await service.handle(d.clientPk, rpc('ping')))?.error).toBe('client revoked');
    expect((await service.handle(c.clientPk, rpc('ping')))?.error).toBe('client revoked');

    const e = await connected(service, s);
    tick(8 * 24 * 3600 * 1000); // past the 7-day cap
    expect((await service.handle(e.clientPk, rpc('ping')))?.error).toBe('client expired');

    const f = await connected(service, s);
    expect(await service.setStatus(s, 'suspended')).toEqual({ ok: true, revoked: 2 }); // the expired one too
    expect((await service.handle(f.clientPk, rpc('ping')))?.error).toMatch(/revoked|suspended/);
    await expect(service.authorize({ subject: s, clientPubkey: getPublicKey(generateSecretKey()) })).rejects.toThrow(/suspended/);
    await service.setStatus(s, 'active');
    await connected(service, s);
  });

  it('rotates a key: old key signs the proof, sessions end, the old key stays sealed', async () => {
    const { service, store } = setup();
    const s = 'email:rot@acme.coop';
    const a = await connected(service, s);
    const r = await service.rotate(s);
    expect(r.from).toBe(a.auth.pubkey);
    expect(verifyKeyRotationProof(r.proof)).toEqual({ from: r.from, to: r.to, at: expect.any(Number) });
    expect((await service.handle(a.clientPk, rpc('ping')))?.error).toBe('client revoked');
    const b = await connected(service, s);
    expect(b.auth.pubkey).toBe(r.to);
    const rec = (await store.getSubject(s))!;
    expect(rec.previous?.[0].pubkey).toBe(r.from);
  });
});

describe('migration from derived custody', () => {
  it('imports every provider with its FROZEN derivation so npubs stay identical', async () => {
    const { service } = setup();
    const derivation = createSecretCustody({ secret: DERIVATION_SECRET });
    const subjects = parseSubjectList(`
      # existing users
      telegram:235114395
      email:ann@acme.coop
      oidc:https://accounts.google.com|1234
      email:ann@acme.coop
      nostr:not-custodial
    `);
    expect(subjects).toHaveLength(4);
    const report = await importDerivedSubjects(service, derivation, subjects);
    expect(report.imported).toHaveLength(3);
    expect(report.failed.map((f) => f.subject)).toEqual(['nostr:not-custodial']);
    for (const s of report.imported) {
      const [provider, ...rest] = s.split(':');
      const expected = await derivation.deriveKey({ provider: provider as 'email', subject: rest.join(':') });
      expect((await service.lookup(s))!.pubkey).toBe(expected.publicKey);
    }
    expect((await service.lookup('telegram:235114395'))!.pubkey).toBe(deriveTelegramNostrKey('235114395', DERIVATION_SECRET).publicKey);
    // Re-running is idempotent; a subject that already holds another key is left alone.
    const again = await importDerivedSubjects(service, derivation, subjects.slice(0, 3));
    expect(again.unchanged).toHaveLength(3);
    await service.rotate('email:ann@acme.coop');
    expect((await importDerivedSubjects(service, derivation, ['email:ann@acme.coop'])).conflict).toEqual(['email:ann@acme.coop']);
    // After migration no derivation secret is needed: new subjects get random keys.
    const fresh = await service.ensureSubject('email:new@acme.coop');
    expect(fresh).toMatchObject({ created: true, origin: 'random' });
  });

  it('creates one key under concurrent first sight', async () => {
    const { service } = setup();
    const [a, b] = await Promise.all([service.ensureSubject('email:race@x.y'), service.ensureSubject('email:race@x.y')]);
    expect(a.pubkey).toBe(b.pubkey);
  });
});
