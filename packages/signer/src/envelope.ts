// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Envelope encryption of one secret per row.
//
//   secret ──AES-256-GCM(DEK, aad=row)──▶ ct
//   DEK (random 32 B per row) ──AES-256-GCM(KEK_row, aad=row)──▶ wrapped
//   KEK_row = custody.wrappingKey(row)   (env HMAC, AWS KMS GenerateMac,
//                                         Cloud KMS MacSign — core KeyCustody)
//
// The row id is the additional authenticated data of both layers, so a
// ciphertext moved to another row does not open. The custody secret never
// leaves its adapter; KEK rotation re-wraps the DEK without touching the
// secret (see `rewrap`).

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { KeyCustody, RotatingCustody } from '@holons/core/auth';

export interface SealedSecret {
  v: 1;
  alg: 'A256GCM';
  /** Custody generation that wrapped the DEK (`KeyCustody.keyId`). */
  kek: string;
  /** base64(iv | ciphertext | tag) of the DEK under the row's KEK. */
  dek: string;
  /** base64(iv | ciphertext | tag) of the secret under the DEK. */
  ct: string;
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

function gcmSeal(key: Uint8Array, plain: Uint8Array, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return b64(Buffer.concat([iv, ct, c.getAuthTag()]));
}

function gcmOpen(key: Uint8Array, sealed: string, aad: string): Uint8Array {
  const raw = unb64(sealed);
  if (raw.length < 12 + 16) throw new Error('envelope: ciphertext too short');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(raw.length - 16);
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAAD(Buffer.from(aad, 'utf8'));
  d.setAuthTag(tag);
  return new Uint8Array(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]));
}

/** Seal `secret` for row `row` under the custody's current KEK. */
export async function sealSecret(custody: KeyCustody, row: string, secret: Uint8Array): Promise<SealedSecret> {
  const dek = randomBytes(32);
  try {
    const kek = await custody.wrappingKey(row);
    return { v: 1, alg: 'A256GCM', kek: custody.keyId, dek: gcmSeal(kek, dek, row), ct: gcmSeal(dek, secret, row) };
  } finally {
    dek.fill(0);
  }
}

function custodyFor(custody: KeyCustody | RotatingCustody, keyId: string): KeyCustody | null {
  if (custody.keyId === keyId) return custody;
  for (const p of ('previous' in custody ? custody.previous : [])) if (p.keyId === keyId) return p;
  return null;
}

/** Open a sealed secret. Throws when the KEK generation is unknown or the row does not match. */
export async function openSecret(custody: KeyCustody | RotatingCustody, row: string, sealed: SealedSecret): Promise<Uint8Array> {
  if (!sealed || sealed.v !== 1 || sealed.alg !== 'A256GCM') throw new Error('envelope: unknown format');
  const c = custodyFor(custody, sealed.kek);
  if (!c) throw new Error(`envelope: no custody for key generation ${sealed.kek}`);
  const kek = await c.wrappingKey(row);
  const dek = gcmOpen(kek, sealed.dek, row);
  try {
    return gcmOpen(dek, sealed.ct, row);
  } finally {
    dek.fill(0);
  }
}

/** Re-wrap the DEK under the current KEK (after a KEK rotation); null when already current. */
export async function rewrap(custody: RotatingCustody, row: string, sealed: SealedSecret): Promise<SealedSecret | null> {
  if (sealed.kek === custody.keyId) return null;
  const c = custodyFor(custody, sealed.kek);
  if (!c) throw new Error(`envelope: no custody for key generation ${sealed.kek}`);
  const dek = gcmOpen(await c.wrappingKey(row), sealed.dek, row);
  try {
    return { ...sealed, kek: custody.keyId, dek: gcmSeal(await custody.wrappingKey(row), dek, row) };
  } finally {
    dek.fill(0);
  }
}
