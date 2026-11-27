// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJsonFileStore, createMemoryStore, verifyAuditChain } from './store.js';

const sealed = { v: 1 as const, alg: 'A256GCM' as const, kek: 'k', dek: 'd', ct: 'c' };
const subject = { subject: 'email:a@b.co', pubkey: 'ab'.repeat(32), sealed, origin: 'random' as const, status: 'active' as const, createdAt: 1 };

describe('signer stores', () => {
  it('memory store returns copies', async () => {
    const s = createMemoryStore();
    await s.putSubject(subject);
    const got = (await s.getSubject('email:a@b.co'))!;
    got.status = 'suspended';
    expect((await s.getSubject('email:a@b.co'))!.status).toBe('active');
    expect((await s.getSubjectByPubkey(subject.pubkey))!.subject).toBe('email:a@b.co');
  });

  it('json store persists state (0600) and a hash-chained audit log', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'signer-store-'));
    const a = createJsonFileStore(dir);
    await a.putSubject(subject);
    await a.putClient({ clientPubkey: 'cd'.repeat(32), subject: subject.subject, role: 'member', secretHash: 'ee', connectedAt: null, createdAt: 1, expiresAt: 9, revokedAt: null });
    await a.appendAudit({ at: 1, subject: subject.subject, client: '', method: 'create', outcome: 'ok' });
    await a.appendAudit({ at: 2, subject: subject.subject, client: 'cd'.repeat(32), method: 'sign_event', kind: 30078, eventId: 'f'.repeat(64), outcome: 'ok' });
    expect(statSync(join(dir, 'signer-state.json')).mode & 0o777).toBe(0o600);

    const b = createJsonFileStore(dir);
    expect((await b.getSubject(subject.subject))!.pubkey).toBe(subject.pubkey);
    expect(await b.listClients(subject.subject)).toHaveLength(1);
    const log = await b.readAudit();
    expect(log.map((e) => e.seq)).toEqual([1, 2]);
    expect(verifyAuditChain(log)).toBe(-1);
    expect(await b.readAudit({ subject: 'email:x@y.z' })).toEqual([]);

    // Tampering with an entry breaks the chain, and the store refuses to open.
    const path = join(dir, 'signer-audit.jsonl');
    writeFileSync(path, readFileSync(path, 'utf8').replace('"kind":30078', '"kind":1'));
    expect(() => createJsonFileStore(dir)).toThrow(/hash chain/);
  });
});
