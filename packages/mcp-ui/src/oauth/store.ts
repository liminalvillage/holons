// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// What the OAuth server remembers between requests.
//
//   clients   dynamically registered OAuth clients (Claude, other MCP hosts)
//   grants    one per consent: the user's pubkey, the NIP-46 signer that
//             signs for them, and the client key this server holds for it
//   tokens    access and refresh tokens, kept as SHA-256 hashes only
//
// A grant's client key can make the user's signer sign until the grant ends,
// so the file store encrypts the whole state with AES-256-GCM under
// HOLONS_MCP_STATE_KEY, and writes it 0600 by atomic rename. Pending
// authorizations and codes live only in memory: they last minutes.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';

export interface Grant {
  id: string;
  clientId: string;
  /** The user this grant acts as (64-hex). */
  pubkey: string;
  /** The NIP-46 signer's own pubkey and relays. */
  signerPubkey: string;
  relays: string[];
  /** The client key the signer authorized for this grant (64-hex). */
  clientSecretKey: string;
  scopes: string[];
  createdAt: number;
  /** Seconds since epoch; the grant and its tokens end here. */
  expiresAt: number;
}

export interface TokenRecord {
  /** `spent`: a rotated refresh token, kept so a second use can be caught. */
  kind: 'access' | 'refresh' | 'spent';
  grantId: string;
  expiresAt: number;
}

interface State {
  clients: Record<string, OAuthClientInformationFull>;
  grants: Record<string, Grant>;
  tokens: Record<string, TokenRecord>;
}

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export class OAuthStore {
  private state: State = { clients: {}, grants: {}, tokens: {} };

  constructor(private readonly persist: (state: State) => void = () => {}, initial?: State) {
    if (initial) this.state = initial;
  }

  getClient(id: string): OAuthClientInformationFull | undefined {
    return this.state.clients[id];
  }

  putClient(client: OAuthClientInformationFull): void {
    this.state.clients[client.client_id] = client;
    this.save();
  }

  getGrant(id: string): Grant | undefined {
    return this.state.grants[id];
  }

  putGrant(grant: Grant): void {
    this.state.grants[grant.id] = grant;
    this.save();
  }

  /** Remove a grant and every token issued under it. */
  deleteGrant(id: string): void {
    delete this.state.grants[id];
    for (const [h, t] of Object.entries(this.state.tokens)) if (t.grantId === id) delete this.state.tokens[h];
    this.save();
  }

  putToken(token: string, record: TokenRecord): void {
    this.putTokens({ [token]: record });
  }

  /** Store several tokens in one write: every save seals the whole state. */
  putTokens(records: Record<string, TokenRecord>): void {
    for (const [token, record] of Object.entries(records)) this.state.tokens[hashToken(token)] = record;
    this.save();
  }

  getToken(token: string): TokenRecord | undefined {
    return this.state.tokens[hashToken(token)];
  }

  deleteToken(token: string): void {
    delete this.state.tokens[hashToken(token)];
    this.save();
  }

  /** Drop expired grants and tokens. */
  sweep(now = Math.floor(Date.now() / 1000)): void {
    let changed = false;
    for (const [id, g] of Object.entries(this.state.grants)) {
      if (g.expiresAt <= now) {
        delete this.state.grants[id];
        changed = true;
      }
    }
    for (const [h, t] of Object.entries(this.state.tokens)) {
      if (t.expiresAt <= now || !this.state.grants[t.grantId]) {
        delete this.state.tokens[h];
        changed = true;
      }
    }
    if (changed) this.save();
  }

  private save(): void {
    this.persist(this.state);
  }
}

/**
 * A key from HOLONS_MCP_STATE_KEY: 64-hex is used as is (prefer it:
 * `openssl rand -hex 32`); a passphrase is stretched with scrypt.
 */
export function stateKey(secret: string): Buffer {
  const s = secret.trim();
  if (!s) throw new Error('HOLONS_MCP_STATE_KEY is empty');
  if (/^[0-9a-f]{64}$/i.test(s)) return Buffer.from(s, 'hex');
  if (s.length < 16) throw new Error('HOLONS_MCP_STATE_KEY is too short: use 64 hex characters (openssl rand -hex 32)');
  return scryptSync(s, 'holons-mcp-oauth-state/v1', 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

const AAD = Buffer.from('holons-mcp-oauth-state/v1');

export function sealState(state: unknown, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(AAD);
  const body = Buffer.concat([cipher.update(JSON.stringify(state), 'utf8'), cipher.final()]);
  return JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), body: body.toString('base64') });
}

export function openState<T>(sealed: string, key: Buffer): T {
  const { v, iv, tag, body } = JSON.parse(sealed);
  if (v !== 1) throw new Error(`unknown OAuth state version ${v}`);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  decipher.setAAD(AAD);
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8'));
}

/**
 * A store kept in `<dir>/mcp-oauth-state.json`, encrypted under `key`.
 * A file that does not decrypt is an error, not an empty start: a wrong key
 * must not silently sign everyone out and overwrite the old state.
 */
export function fileStore(dir: string, key: Buffer): OAuthStore {
  const file = join(dir, 'mcp-oauth-state.json');
  let initial: State | undefined;
  try {
    initial = openState<State>(readFileSync(file, 'utf8'), key);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(`Could not open ${file} (wrong HOLONS_MCP_STATE_KEY?): ${(err as Error).message}`);
    }
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  return new OAuthStore((state) => {
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, sealState(state, key), { mode: 0o600 });
    renameSync(tmp, file);
  }, initial);
}
