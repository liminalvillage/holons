// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Holons ID accounts: one key that several sign-ins open, a key a person
// brings, and a key leaving for the person's own device.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { bytesToHex } from '@noble/hashes/utils';
import { generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure';
import {
  createSecretCustody,
  createSignerControlClient,
  deriveTelegramNostrKey,
  isAccountSubjectId,
  openReleasedKey,
  passkeySignIn,
  parseBunkerUrl,
  sealAdoptedKey,
  withRotation,
} from '@holons/core/auth';
import { startControlServer } from './http.js';
import { createSignerService } from './service.js';
import { createMemoryStore, verifyAuditChain } from './store.js';

const DERIVATION_SECRET = 'legacy-derivation-secret-for-tests';
const kek = () => withRotation(createSecretCustody({ secret: 'kek-for-tests', keyId: 'kek:test' }));

function setup(extra: Partial<Parameters<typeof createSignerService>[0]> = {}) {
  const store = createMemoryStore();
  const bunkerSecretKey = generateSecretKey();
  const service = createSignerService({ store, custody: kek(), bunkerSecretKey, relays: ['ws://127.0.0.1:1'], ...extra });
  return { service, store, bunkerSecretKey };
}

async function opened(service: ReturnType<typeof setup>['service'], signIn: string, key?: Parameters<typeof service.openAccount>[0]['key']) {
  const r = await service.openAccount({ signIn, key });
  if (!r.ok) throw new Error(`open refused: ${r.reason}`);
  return r;
}

describe('accounts', () => {
  it('a first sign-in opens a new account with a random key; the next one finds it', async () => {
    const { service, store } = setup();
    const first = await opened(service, 'email:ann@example.org');
    expect(first.created).toBe(true);
    expect(isAccountSubjectId(first.account)).toBe(true);
    const again = await opened(service, 'email:ann@example.org');
    expect(again).toMatchObject({ account: first.account, pubkey: first.pubkey, created: false });
    expect(await service.resolveSignIn('email:ann@example.org')).toEqual({ account: first.account, pubkey: first.pubkey, status: 'active' });
    expect(await service.resolveSignIn('email:bob@example.org')).toBeNull();
    expect((await store.getSubject(first.account))!.origin).toBe('random');
    // The row is the account's, not the address's: nothing is keyed by the sign-in.
    expect(await store.getSubject('email:ann@example.org')).toBeNull();
  });

  it('two first sign-ins at once make one account', async () => {
    const { service, store } = setup();
    const [a, b] = await Promise.all([opened(service, 'email:ann@example.org'), opened(service, 'email:ann@example.org')]);
    expect(a.pubkey).toBe(b.pubkey);
    expect([a.created, b.created].filter(Boolean)).toHaveLength(1);
    expect(await store.listSubjects()).toHaveLength(1);
  });

  it('a second sign-in linked to the account opens the same key', async () => {
    const { service } = setup();
    const ann = await opened(service, 'email:ann@example.org');
    const google = 'oidc:https://accounts.google.com|1234';
    expect(await service.linkSignIn(ann.account, google)).toEqual({ ok: true });
    expect(await service.linkSignIn(ann.account, google)).toEqual({ ok: true }); // idempotent
    expect((await service.resolveSignIn(google))!.pubkey).toBe(ann.pubkey);
    expect((await opened(service, google)).created).toBe(false);
    expect((await service.signIns(ann.account)).map((s) => s.signIn).sort()).toEqual(['email:ann@example.org', google].sort());
  });

  it('a sign-in that opens one account cannot be linked to another', async () => {
    const { service } = setup();
    const ann = await opened(service, 'email:ann@example.org');
    const bob = await opened(service, 'email:bob@example.org');
    expect(await service.linkSignIn(bob.account, 'email:ann@example.org')).toEqual({ ok: false, reason: 'taken' });
    expect((await service.resolveSignIn('email:ann@example.org'))!.pubkey).toBe(ann.pubkey);
    expect(await service.linkSignIn('account:' + '0'.repeat(32), 'email:new@example.org')).toEqual({ ok: false, reason: 'unknown-account' });
    await expect(service.linkSignIn(ann.account, ann.account)).rejects.toThrow(/not a sign-in/);
  });

  it('a sign-in can be unlinked, but never the last one', async () => {
    const { service } = setup();
    const ann = await opened(service, 'email:ann@example.org');
    expect(await service.unlinkSignIn(ann.account, 'email:ann@example.org')).toEqual({ ok: false, reason: 'last' });
    await service.linkSignIn(ann.account, 'telegram:77');
    expect(await service.unlinkSignIn(ann.account, 'email:bob@example.org')).toEqual({ ok: false, reason: 'not-linked' });
    expect(await service.unlinkSignIn(ann.account, 'email:ann@example.org')).toEqual({ ok: true });
    expect(await service.resolveSignIn('email:ann@example.org')).toBeNull();
    expect((await service.resolveSignIn('telegram:77'))!.pubkey).toBe(ann.pubkey);
    // Freed, the address opens a NEW account: it no longer leads to Ann's key.
    expect((await opened(service, 'email:ann@example.org')).pubkey).not.toBe(ann.pubkey);
  });

  it('a Telegram sign-in opens the key the bot derives; other providers get a new one', async () => {
    const importFrom = createSecretCustody({ secret: DERIVATION_SECRET });
    const { service, store } = setup({ importFrom, importProviders: ['telegram'] });
    const tg = await opened(service, 'telegram:4242');
    expect(tg.pubkey).toBe(deriveTelegramNostrKey('4242', DERIVATION_SECRET).publicKey);
    expect((await store.getSubject(tg.account))!.origin).toBe('imported');
    const mail = await opened(service, 'email:ann@example.org');
    const derived = await importFrom.deriveKey({ provider: 'email', subject: 'ann@example.org' });
    expect(mail.pubkey).not.toBe(derived.publicKey);
    expect((await store.getSubject(mail.account))!.origin).toBe('random');
  });

  it('a person brings the key they already hold', async () => {
    const { service, store, bunkerSecretKey } = setup();
    const own = generateSecretKey();
    const key = sealAdoptedKey(own, getPublicKey(bunkerSecretKey));
    const acct = await opened(service, 'email:ann@example.org', key);
    expect(acct.pubkey).toBe(getPublicKey(own));
    expect((await store.getSubject(acct.account))!.origin).toBe('adopted');
    // The row holds ciphertext only.
    expect(JSON.stringify(await store.listSubjects())).not.toContain(bytesToHex(own));
    // Bringing the same key again is the same account…
    expect(await service.openAccount({ signIn: 'email:ann@example.org', key })).toMatchObject({ ok: true, created: false });
    // …another key for a sign-in that has an account is refused, and nothing changes;
    const other = sealAdoptedKey(generateSecretKey(), getPublicKey(bunkerSecretKey));
    expect(await service.openAccount({ signIn: 'email:ann@example.org', key: other })).toEqual({ ok: false, reason: 'exists' });
    // …and a key one account holds cannot open a second.
    expect(await service.openAccount({ signIn: 'email:bob@example.org', key })).toEqual({ ok: false, reason: 'key-taken' });
    expect(await service.resolveSignIn('email:bob@example.org')).toBeNull();
  });

  it('refuses a key that was not sealed by its holder to this signer', async () => {
    const { service, bunkerSecretKey } = setup();
    const own = generateSecretKey();
    const victim = getPublicKey(generateSecretKey());
    const good = sealAdoptedKey(own, getPublicKey(bunkerSecretKey));
    // Claiming someone else's pubkey over one's own ciphertext.
    expect(await service.openAccount({ signIn: 'email:a@example.org', key: { pubkey: victim, sealed: good.sealed } })).toEqual({ ok: false, reason: 'bad-key' });
    // Sealed to another signer.
    const elsewhere = sealAdoptedKey(own, getPublicKey(generateSecretKey()));
    expect(await service.openAccount({ signIn: 'email:a@example.org', key: elsewhere })).toEqual({ ok: false, reason: 'bad-key' });
    expect(await service.openAccount({ signIn: 'email:a@example.org', key: { pubkey: good.pubkey, sealed: 'junk' } })).toEqual({ ok: false, reason: 'bad-key' });
    // The signer's own key is nobody's account.
    expect(await service.openAccount({ signIn: 'email:a@example.org', key: sealAdoptedKey(bunkerSecretKey, getPublicKey(bunkerSecretKey)) })).toEqual({ ok: false, reason: 'bad-key' });
    expect(await service.resolveSignIn('email:a@example.org')).toBeNull();
  });

  it('an account signs over NIP-46 like any subject; an unknown account is not created by naming it', async () => {
    const { service } = setup();
    const ann = await opened(service, 'email:ann@example.org');
    const client = generateSecretKey();
    const auth = await service.authorize({ subject: ann.account, clientPubkey: getPublicKey(client) });
    expect(auth.pubkey).toBe(ann.pubkey);
    const bp = parseBunkerUrl(auth.bunker)!;
    expect((await service.handle(getPublicKey(client), { id: '1', method: 'connect', params: [bp.pubkey, bp.secret!] }))?.result).toBe('ack');
    const res = await service.handle(getPublicKey(client), { id: '2', method: 'sign_event', params: [JSON.stringify({ kind: 30078, created_at: 1, tags: [], content: '' })] });
    const ev = JSON.parse(res!.result!);
    expect(ev.pubkey).toBe(ann.pubkey);
    expect(verifyEvent(ev)).toBe(true);
    await expect(service.authorize({ subject: 'account:' + 'f'.repeat(32), clientPubkey: getPublicKey(client) })).rejects.toThrow(/unknown account/);
    await expect(service.ensureSubject('account:' + 'f'.repeat(32))).rejects.toThrow(/unknown account/);
  });
});

describe('a passkey as a sign-in', () => {
  const passkey = () => passkeySignIn(getPublicKey(generateSecretKey()));

  it('is linked to an account that exists, resolves to it, and can be removed', async () => {
    const { service, store } = setup();
    const ann = await opened(service, 'email:ann@example.org');
    const pk = passkey();
    expect(await service.linkSignIn(ann.account, pk)).toEqual({ ok: true });
    expect(await service.resolveSignIn(pk)).toMatchObject({ account: ann.account, pubkey: ann.pubkey });
    expect((await service.signIns(ann.account)).map((s) => s.signIn)).toContain(pk);
    // Named as a passkey in the log, never by its key.
    const audit = await store.readAudit({ subject: ann.account });
    expect(audit.at(-1)).toMatchObject({ method: 'link', reason: 'passkey' });
    expect(await service.unlinkSignIn(ann.account, pk)).toEqual({ ok: true });
    expect(await service.resolveSignIn(pk)).toBeNull();
  });

  it('never opens an account of its own', async () => {
    const { service } = setup({ importFrom: createSecretCustody({ secret: DERIVATION_SECRET }) });
    await expect(service.openAccount({ signIn: passkey() })).rejects.toThrow(/does not open one/);
  });

  it('opens one account only', async () => {
    const { service } = setup();
    const ann = await opened(service, 'email:ann@example.org');
    const bob = await opened(service, 'email:bob@example.org');
    const pk = passkey();
    await service.linkSignIn(ann.account, pk);
    expect(await service.linkSignIn(bob.account, pk)).toEqual({ ok: false, reason: 'taken' });
  });

  it('an account is found by its own key, and by nothing else', async () => {
    const { service } = setup();
    const ann = await opened(service, 'email:ann@example.org');
    expect(await service.accountOfKey(ann.pubkey)).toEqual({ account: ann.account, pubkey: ann.pubkey, status: 'active' });
    expect(await service.accountOfKey(getPublicKey(generateSecretKey()))).toBeNull();
    expect(await service.accountOfKey('not a key')).toBeNull();
    // A tenant row (keyed by its sign-in) is no account.
    const tenant = await service.ensureSubject('email:tenant@example.org');
    expect(await service.accountOfKey(tenant.pubkey)).toBeNull();
  });

  it('does not outlive a change of key: whoever added one on the old key\'s word is out', async () => {
    const { service, store } = setup();
    const ann = await opened(service, 'email:ann@example.org');
    const pk = passkey();
    expect(await service.linkSignIn(ann.account, pk)).toEqual({ ok: true });
    const turned = await service.rotate(ann.account);
    expect(turned.to).not.toBe(ann.pubkey);
    expect(await service.resolveSignIn(pk)).toBeNull();
    // The other ways in still open the account, with its new key.
    expect(await service.resolveSignIn('email:ann@example.org')).toMatchObject({ account: ann.account, pubkey: turned.to });
    const audit = await store.readAudit({ subject: ann.account });
    expect(audit.some((a) => a.method === 'unlink' && /passkey/.test(a.reason ?? ''))).toBe(true);
  });

  it('its key cannot be brought as another account\'s key', async () => {
    const { service, bunkerSecretKey } = setup();
    const ann = await opened(service, 'email:ann@example.org');
    const own = generateSecretKey();
    expect(await service.linkSignIn(ann.account, passkeySignIn(getPublicKey(own)))).toEqual({ ok: true });
    const key = sealAdoptedKey(own, getPublicKey(bunkerSecretKey));
    expect(await service.openAccount({ signIn: 'email:bob@example.org', key })).toEqual({ ok: false, reason: 'key-taken' });
  });
});

describe('release: a key leaves for the person\'s own device', () => {
  it('is refused unless the deployment allows it', async () => {
    const { service, store } = setup();
    const ann = await opened(service, 'email:ann@example.org');
    const device = getPublicKey(generateSecretKey());
    await expect(service.release({ subject: ann.account, clientPubkey: device })).rejects.toThrow(/does not release keys/);
    const log = await store.readAudit({ subject: ann.account });
    expect(log.find((e) => e.method === 'release')).toMatchObject({ outcome: 'denied', client: device });
  });

  it('opens only with the client key it was sealed to, and is the account\'s key', async () => {
    const { service, store } = setup({ allowRelease: true });
    const ann = await opened(service, 'email:ann@example.org');
    const device = generateSecretKey();
    const out = await service.release({ subject: ann.account, clientPubkey: getPublicKey(device) });
    expect(out.pubkey).toBe(ann.pubkey);
    const hex = openReleasedKey({ sealed: out.sealed, pubkey: out.pubkey, clientSecretKey: device });
    expect(hex).toMatch(/^[0-9a-f]{64}$/);
    expect(getPublicKey(Uint8Array.from(Buffer.from(hex!, 'hex')))).toBe(ann.pubkey);
    // Another device's key, or a lie about whose key it is, opens nothing.
    expect(openReleasedKey({ sealed: out.sealed, pubkey: out.pubkey, clientSecretKey: generateSecretKey() })).toBeNull();
    expect(openReleasedKey({ sealed: out.sealed, pubkey: getPublicKey(generateSecretKey()), clientSecretKey: device })).toBeNull();
    // Audited, with the device's key and no content; the chain holds.
    const log = await store.readAudit({ subject: ann.account });
    expect(log.find((e) => e.method === 'release' && e.outcome === 'ok')).toMatchObject({ client: getPublicKey(device) });
    expect(JSON.stringify(log)).not.toContain(hex!);
    expect(verifyAuditChain(await store.readAudit())).toBe(-1);
  });

  it('is refused for a suspended account, for the signer\'s key and for the key itself', async () => {
    const { service, bunkerSecretKey } = setup({ allowRelease: true });
    const ann = await opened(service, 'email:ann@example.org');
    await expect(service.release({ subject: ann.account, clientPubkey: getPublicKey(bunkerSecretKey) })).rejects.toThrow(/device key/);
    await expect(service.release({ subject: ann.account, clientPubkey: ann.pubkey })).rejects.toThrow(/device key/);
    await expect(service.release({ subject: ann.account, clientPubkey: 'nope' })).rejects.toThrow(/64-hex/);
    await expect(service.release({ subject: 'account:' + '1'.repeat(32), clientPubkey: getPublicKey(generateSecretKey()) })).rejects.toThrow(/unknown subject/);
    await service.setStatus(ann.account, 'suspended');
    await expect(service.release({ subject: ann.account, clientPubkey: getPublicKey(generateSecretKey()) })).rejects.toThrow(/suspended/);
  });

  it('a released key cannot be replayed as a key someone brings', async () => {
    // Release to a device key, then try to pass that ciphertext off as an
    // adoption: the two directions are sealed under different words.
    const { service, bunkerSecretKey } = setup({ allowRelease: true });
    const ann = await opened(service, 'email:ann@example.org');
    const device = generateSecretKey();
    const out = await service.release({ subject: ann.account, clientPubkey: getPublicKey(device) });
    expect(await service.openAccount({ signIn: 'email:eve@example.org', key: { pubkey: ann.pubkey, sealed: out.sealed } })).toEqual({ ok: false, reason: 'bad-key' });
    expect(getPublicKey(bunkerSecretKey)).not.toBe(ann.pubkey);
  });
});

describe('control API: accounts', () => {
  const API_SECRET = 'a'.repeat(48);
  let http: Server;
  let url: string;
  let bunkerPubkey: string;

  beforeAll(async () => {
    const { service } = setup({ allowRelease: true });
    bunkerPubkey = service.bunkerPubkey;
    http = await startControlServer({ service, secret: API_SECRET, port: 0 });
    const addr = http.address();
    url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  });
  afterAll(() => new Promise<void>((r) => http.close(() => r())));

  it('opens, links, lists, unlinks and releases through the signed channel', async () => {
    const control = createSignerControlClient({ url, secret: API_SECRET, signerPubkey: bunkerPubkey });
    expect(await control.resolveSignIn('email:ann@example.org')).toBeNull();
    const ann = await control.openAccount({ signIn: 'email:ann@example.org' });
    if (!ann.ok) throw new Error('refused');
    expect(await control.resolveSignIn('email:ann@example.org')).toMatchObject({ account: ann.account, pubkey: ann.pubkey });
    expect(await control.linkSignIn(ann.account, 'telegram:9')).toEqual({ ok: true });
    expect((await control.signIns(ann.account)).map((s) => s.signIn)).toEqual(expect.arrayContaining(['email:ann@example.org', 'telegram:9']));
    expect(await control.unlinkSignIn(ann.account, 'telegram:9')).toEqual({ ok: true });
    expect(await control.unlinkSignIn(ann.account, 'email:ann@example.org')).toEqual({ ok: false, reason: 'last' });
    const device = generateSecretKey();
    const out = await control.release({ subject: ann.account, clientPubkey: getPublicKey(device) });
    expect(openReleasedKey({ sealed: out.sealed, pubkey: out.pubkey, clientSecretKey: device })).toMatch(/^[0-9a-f]{64}$/);
    // A key brought through the channel.
    const own = generateSecretKey();
    const bob = await control.openAccount({ signIn: 'email:bob@example.org', key: sealAdoptedKey(own, bunkerPubkey) });
    expect(bob).toMatchObject({ ok: true, pubkey: getPublicKey(own), created: true });
    // Refusals of ours come back as plain words, not as "internal error".
    await expect(control.resolveSignIn('account:' + '0'.repeat(32))).rejects.toThrow(/not a sign-in/);
    await expect(createSignerControlClient({ url, secret: 'x'.repeat(40) }).openAccount({ signIn: 'email:c@example.org' })).rejects.toThrow(/bad signature/);
  });
});
