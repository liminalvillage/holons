// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

/**
 * `@holons/core/belfry` — running Holons on a community's Open Belfry.
 *
 * A belfry (https://openbelfry.org) is a community's own Nostr home: a
 * members-only relay, a groups relay for channels, a Blossom file server and
 * a signer that holds each member's key under an address like
 * `name@community.org`. An app is at home there when it does three things,
 * and this domain owns the rules for each:
 *
 *   1. finds the belfry from a domain or a member's address
 *      (`/.well-known/belfry.json`) — `discoverBelfry`, `parseBelfryJson`;
 *   2. lets a member sign in with their belfry address: OAuth 2.0 code +
 *      PKCE on the belfry's sign-in page, answered with a `bunker://` URL
 *      that `@holons/core/holosphere` `remoteSignerFromBunker` connects to —
 *      `createBelfryPkce`, `belfryAuthorizeUrl`, `readBelfryCallback`,
 *      `exchangeBelfryCode`;
 *   3. reads and writes on the belfry's own relay and file server —
 *      `belfryHolonsEnv`, and, for a service key such as the bot's,
 *      `requestBelfryAgentSeat` / `belfryAgentSeat` (an admin of the belfry
 *      lets the key in as their agent).
 *
 * Pure rules plus `fetch` calls the caller can replace; no UI, no storage.
 * The belfry decides who gets a session: only apps one of its admins
 * approved (by the address of `redirectUri`) are answered with a bunker URL.
 */

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, randomBytes } from '@noble/hashes/utils';
import type { Event } from 'nostr-tools/pure';
import { NIP98_KIND } from '../auth/nip98.js';
import { parseBunkerUrl } from '../auth/signer.js';

const HEX64 = /^[0-9a-f]{64}$/;
const enc = new TextEncoder();

/** Why a belfry call failed, as a short machine-readable code. */
export type BelfryErrorCode =
  | 'bad_domain'
  | 'unreachable'
  | 'not_a_belfry'
  | 'no_sign_in'
  | 'no_agents'
  | 'state_mismatch'
  | 'denied'
  | 'no_code'
  | 'token_failed'
  | 'bad_answer'
  | 'request_failed';

export class BelfryError extends Error {
  constructor(
    public readonly code: BelfryErrorCode,
    message: string,
    /** The belfry's own error word, when it sent one (`login_required`, `in_already`, …). */
    public readonly detail?: string,
  ) {
    super(message);
    this.name = 'BelfryError';
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function fetchOf(f?: FetchLike): FetchLike {
  const g = f ?? (globalThis.fetch as FetchLike | undefined);
  if (!g) throw new BelfryError('unreachable', 'No fetch is available here');
  return g;
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

/**
 * The belfry's domain from what a person types: `name@community.org`,
 * `https://community.org/…` or `community.org`. Null when it names no public
 * host (no dot, an IP address, `localhost`, …).
 */
export function belfryDomainOf(input: string): string | null {
  let s = String(input ?? '').trim().toLowerCase();
  if (!s) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) {
    try {
      s = new URL(s).hostname;
    } catch {
      return null;
    }
  } else {
    const at = s.lastIndexOf('@');
    if (at >= 0) s = s.slice(at + 1);
    s = s.split(/[/?#]/)[0];
  }
  s = s.replace(/\.$/, '');
  if (s.length > 253 || !/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(s)) return null;
  if (/\.(local|localhost|internal|lan|home|corp|arpa)$/.test(s)) return null;
  return s;
}

/** Where a belfry describes itself. */
export function belfryJsonUrl(domain: string): string {
  return `https://${domain}/.well-known/belfry.json`;
}

/** What Holons needs to know about a belfry, read from its `belfry.json`. */
export interface Belfry {
  /** The belfry's primary domain (the `@domain` of its members' addresses). */
  domain: string;
  /** The community's name, for buttons and menus. */
  name: string;
  /** The belfry's own key (64-hex), or null. */
  pubkey: string | null;
  /** Its admins' keys (64-hex). */
  admins: string[];
  relays: {
    /** Members-only relay: profiles, calendar (NIP-52), private messages. */
    community: string | null;
    /** NIP-29 relay: channels, groups and their to-do lists. */
    groups: string | null;
    /** Where the signer listens for NIP-46. */
    signer: string[];
  };
  /** Blossom file server, or null. */
  blossom: string | null;
  /** Base of the NIP-98 signed API, or null. */
  api: string | null;
  /** The sign-in page for web apps; null when this belfry has none. */
  signIn: { authorize: string; token: string; logout: string | null } | null;
  /** Where a service key asks to join as an agent; null when not offered. */
  agentsJoin: { api: string; instructions: string | null } | null;
}

function httpsUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password ? v : null;
  } catch {
    return null;
  }
}

function wssUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'wss:' && !u.username && !u.password ? v.replace(/\/$/, '') : null;
  } catch {
    return null;
  }
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * Read a `belfry.json` document. Every address is checked (`https://` for
 * pages and APIs, `wss://` for relays) and dropped when it is anything else:
 * the document comes from the network, and what it names is where a person
 * is sent to sign in. Throws `not_a_belfry` when it is not a belfry's.
 */
export function parseBelfryJson(doc: unknown, askedDomain?: string): Belfry {
  const d = obj(doc);
  const domain = belfryDomainOf(typeof d.domain === 'string' ? d.domain : (askedDomain ?? ''));
  if (typeof d.belfry !== 'number' || !domain) {
    throw new BelfryError('not_a_belfry', 'That address does not answer as a belfry');
  }
  const relays = obj(d.relays);
  const connect = obj(obj(d.sign_in).connect);
  const join = obj(d.agents_join);
  const authorize = httpsUrl(connect.authorize);
  const token = httpsUrl(connect.token);
  const joinApi = httpsUrl(join.api);
  const nostrKey = obj(d.nostr).pubkey;
  return {
    domain,
    name: typeof d.name === 'string' && d.name.trim() ? d.name.trim().slice(0, 80) : domain,
    pubkey: typeof nostrKey === 'string' && HEX64.test(nostrKey) ? nostrKey : null,
    admins: Array.isArray(d.admins) ? d.admins.filter((k): k is string => typeof k === 'string' && HEX64.test(k)) : [],
    relays: {
      community: wssUrl(relays.community),
      groups: wssUrl(relays.groups),
      signer: (Array.isArray(relays.signer) ? relays.signer : []).map(wssUrl).filter((r): r is string => r !== null),
    },
    blossom: httpsUrl(d.blossom)?.replace(/\/$/, '') ?? null,
    api: httpsUrl(obj(d.api).base)?.replace(/\/$/, '') ?? null,
    signIn: authorize && token ? { authorize, token, logout: httpsUrl(connect.logout) } : null,
    agentsJoin: joinApi ? { api: joinApi, instructions: httpsUrl(join.instructions) } : null,
  };
}

/** Find the belfry behind a domain or a member's address. */
export async function discoverBelfry(input: string, opts: { fetch?: FetchLike; signal?: AbortSignal } = {}): Promise<Belfry> {
  const domain = belfryDomainOf(input);
  if (!domain) throw new BelfryError('bad_domain', 'Type an address like name@community.org');
  let res: Response;
  try {
    res = await fetchOf(opts.fetch)(belfryJsonUrl(domain), { headers: { Accept: 'application/json' }, signal: opts.signal });
  } catch {
    throw new BelfryError('unreachable', `Could not reach ${domain}`);
  }
  if (!res.ok) throw new BelfryError('not_a_belfry', `${domain} does not answer as a belfry`);
  let doc: unknown;
  try {
    doc = await res.json();
  } catch {
    throw new BelfryError('not_a_belfry', `${domain} does not answer as a belfry`);
  }
  return parseBelfryJson(doc, domain);
}

// ---------------------------------------------------------------------------
// Holons on the belfry's relay and file server
// ---------------------------------------------------------------------------

/**
 * The deployment settings (`.env.example`) that put a Holons bot or server
 * on a belfry: records go to its community relay, which asks for NIP-42
 * AUTH, and pictures to its Blossom server. The `VITE_*` twins are for the
 * browser builds. The key that signs (`HOLOSPHERE_NSEC`) must be let in by
 * the belfry first — see `requestBelfryAgentSeat`.
 */
export function belfryHolonsEnv(belfry: Belfry): Record<string, string> {
  const env: Record<string, string> = {};
  if (belfry.relays.community) {
    env.HOLOSPHERE_RELAYS = belfry.relays.community;
    env.VITE_HOLOSPHERE_RELAYS = belfry.relays.community;
    env.HOLOSPHERE_RELAY_AUTH = belfry.relays.community;
  }
  if (belfry.blossom) {
    env.MEDIA_SERVERS = belfry.blossom;
    env.VITE_MEDIA_SERVERS = belfry.blossom;
  }
  return env;
}

// ---------------------------------------------------------------------------
// Sign in with a belfry address (OAuth 2.0 code + PKCE → bunker URL)
// ---------------------------------------------------------------------------

function base64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function base64url(bytes: Uint8Array): string {
  return base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** What the app keeps (per tab) between leaving for the sign-in page and coming back. */
export interface BelfryPkce {
  /** Sent only with the code, to the token address. */
  verifier: string;
  /** S256 of the verifier, sent with the person. */
  challenge: string;
  /** Random; the answer must carry the same one. */
  state: string;
}

/** A fresh verifier, its S256 challenge and a state. `random` is for tests. */
export function createBelfryPkce(random: (n: number) => Uint8Array = randomBytes): BelfryPkce {
  const verifier = base64url(random(32));
  return { verifier, challenge: base64url(sha256(enc.encode(verifier))), state: base64url(random(16)) };
}

export interface BelfryApp {
  /** The app's name for itself. The belfry shows the address, never this. */
  clientId: string;
  /** The page the person comes back to. Admins approve an app by this address (without query or fragment). */
  redirectUri: string;
}

/**
 * The address to send the person to. With `silent`, a browser the belfry
 * already knows comes straight back; an approved app whose visitor is not
 * signed in gets `error=login_required`, and an app nobody approved gets no
 * answer at all (the belfry shows its own page).
 */
export function belfryAuthorizeUrl(belfry: Belfry, app: BelfryApp, pkce: Pick<BelfryPkce, 'challenge' | 'state'>, opts: { silent?: boolean } = {}): string {
  if (!belfry.signIn) throw new BelfryError('no_sign_in', `${belfry.name} has no sign-in page for apps`);
  if (!httpsUrl(app.redirectUri) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(app.redirectUri)) {
    throw new BelfryError('no_sign_in', 'The return address must be an https:// page');
  }
  const u = new URL(belfry.signIn.authorize);
  u.searchParams.set('client_id', app.clientId);
  u.searchParams.set('redirect_uri', app.redirectUri);
  u.searchParams.set('state', pkce.state);
  u.searchParams.set('code_challenge', pkce.challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  if (opts.silent) u.searchParams.set('prompt', 'none');
  return u.toString();
}

/**
 * Read the answer on the return page (`location.search`). Throws
 * `state_mismatch` for an answer this tab did not ask for, `denied` with the
 * belfry's error word (`login_required`, `access_denied`, …), `no_code`.
 */
export function readBelfryCallback(search: string | URLSearchParams, expectedState: string): { code: string } {
  const q = typeof search === 'string' ? new URLSearchParams(search.replace(/^[?#]/, '')) : search;
  if (!expectedState || q.get('state') !== expectedState) {
    throw new BelfryError('state_mismatch', 'This sign-in answer is not for a sign-in started here');
  }
  const error = q.get('error');
  if (error) throw new BelfryError('denied', 'The belfry did not sign you in', q.get('error_description') || error);
  const code = q.get('code');
  if (!code) throw new BelfryError('no_code', 'The belfry sent no sign-in code');
  return { code };
}

/** A member's open session: connect to `bunkerUrl` with a fresh client key. */
export interface BelfrySession {
  /** `bunker://…` — its secret binds the first client key that connects. */
  bunkerUrl: string;
  /** The member's own key (64-hex): what `get_public_key` must return. */
  pubkey: string;
}

/**
 * Exchange the code for the member's session. Connect to it with
 * `remoteSignerFromBunker({ bunker: session.bunkerUrl, expectPubkey:
 * session.pubkey })`; the app never sees the member's key.
 */
export async function exchangeBelfryCode(
  belfry: Belfry,
  app: BelfryApp,
  grant: { code: string; verifier: string },
  opts: { fetch?: FetchLike; signal?: AbortSignal } = {},
): Promise<BelfrySession> {
  if (!belfry.signIn) throw new BelfryError('no_sign_in', `${belfry.name} has no sign-in page for apps`);
  let res: Response;
  try {
    res = await fetchOf(opts.fetch)(belfry.signIn.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        code: grant.code,
        client_id: app.clientId,
        redirect_uri: app.redirectUri,
        code_verifier: grant.verifier,
      }),
      signal: opts.signal,
    });
  } catch {
    throw new BelfryError('unreachable', `Could not reach ${belfry.name}`);
  }
  const body = obj(await res.json().catch(() => null));
  if (!res.ok) {
    throw new BelfryError('token_failed', `${belfry.name} did not open a session`, typeof body.error === 'string' ? body.error : `http_${res.status}`);
  }
  const bunkerUrl = typeof body.bunker_url === 'string' ? body.bunker_url : '';
  const pubkey = typeof body.pubkey === 'string' ? body.pubkey.toLowerCase() : '';
  if (!parseBunkerUrl(bunkerUrl) || !HEX64.test(pubkey)) {
    throw new BelfryError('bad_answer', `${belfry.name} answered without a usable session`);
  }
  return { bunkerUrl, pubkey };
}

/** Where to send the person so that signing out here also ends the belfry sign-in; null when not offered. */
export function belfryLogoutUrl(belfry: Belfry, returnTo: string): string | null {
  if (!belfry.signIn?.logout) return null;
  const u = new URL(belfry.signIn.logout);
  u.searchParams.set('return_to', returnTo);
  return u.toString();
}

// ---------------------------------------------------------------------------
// A service key asks to join (the bot, an MCP server)
// ---------------------------------------------------------------------------

/** Signs with the key that asks: `signerFromSecretKey(…)` or a remote signer's `signEvent`. */
export type BelfrySign = (template: { kind: number; created_at: number; tags: string[][]; content: string }) => Event | Promise<Event>;

/**
 * The `Authorization` header a belfry's API asks for: a NIP-98 event bound
 * to the URL, the method and the exact body (`payload` = its SHA-256). Each
 * one works once, so every call signs a new one.
 */
export async function belfryAuthorization(sign: BelfrySign, target: { url: string; method: string; body?: string }, now = Math.floor(Date.now() / 1000)): Promise<string> {
  const tags = [
    ['u', target.url],
    ['method', target.method.toUpperCase()],
  ];
  if (target.body !== undefined) tags.push(['payload', bytesToHex(sha256(enc.encode(target.body)))]);
  const event = await sign({ kind: NIP98_KIND, created_at: now, tags, content: '' });
  return `Nostr ${base64(enc.encode(JSON.stringify(event)))}`;
}

/** Where a join request stands. `approved` carries what the key may now use. */
export interface BelfryAgentSeat {
  id: string | null;
  state: 'pending' | 'approved' | 'declined' | 'removed';
  /** The admin whose agent this key is (approved only). */
  owner: { pubkey: string; name: string | null } | null;
}

async function agentCall(belfry: Belfry, url: string, body: Record<string, unknown>, sign: BelfrySign, opts: { fetch?: FetchLike; now?: number }): Promise<BelfryAgentSeat> {
  const text = JSON.stringify(body);
  let res: Response;
  try {
    res = await fetchOf(opts.fetch)(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: await belfryAuthorization(sign, { url, method: 'POST', body: text }, opts.now) },
      body: text,
    });
  } catch {
    throw new BelfryError('unreachable', `Could not reach ${belfry.name}`);
  }
  const answer = obj(await res.json().catch(() => null));
  if (!res.ok) {
    throw new BelfryError('request_failed', `${belfry.name} did not take the request`, typeof answer.error === 'string' ? answer.error : `http_${res.status}`);
  }
  const state = answer.state;
  if (state !== 'pending' && state !== 'approved' && state !== 'declined' && state !== 'removed') {
    throw new BelfryError('bad_answer', `${belfry.name} answered without a state`);
  }
  const owner = obj(answer.owner);
  return {
    id: answer.id == null ? null : String(answer.id),
    state,
    owner: typeof owner.pubkey === 'string' && HEX64.test(owner.pubkey) ? { pubkey: owner.pubkey, name: typeof owner.name === 'string' ? owner.name : null } : null,
  };
}

/**
 * Ask a belfry to let a service key in as an admin's agent, so it may read
 * and write on the members-only relays. `forAdmin` (an admin's e-mail or
 * `name@domain`) asks only that admin. The belfry e-mails its admins: call
 * this once, on an operator's word, never on a schedule. Asking again while
 * it waits gives the same answer; `detail` is `in_already` for a key that is
 * in, `too_many` or `busy` when the belfry wants no more requests for now.
 */
export async function requestBelfryAgentSeat(
  belfry: Belfry,
  ask: { name: string; about?: string; forAdmin?: string },
  sign: BelfrySign,
  opts: { fetch?: FetchLike; now?: number } = {},
): Promise<BelfryAgentSeat> {
  if (!belfry.agentsJoin) throw new BelfryError('no_agents', `${belfry.name} does not take agents`);
  const name = ask.name.trim();
  if (!name) throw new BelfryError('request_failed', 'An agent needs a name');
  const body: Record<string, unknown> = { name };
  if (ask.about?.trim()) body.about = ask.about.trim();
  if (ask.forAdmin?.trim()) body.for = ask.forAdmin.trim();
  return agentCall(belfry, belfry.agentsJoin.api, body, sign, opts);
}

/** Where this key's join request stands (ask about once a minute, not more often). */
export async function belfryAgentSeat(belfry: Belfry, sign: BelfrySign, opts: { fetch?: FetchLike; now?: number } = {}): Promise<BelfryAgentSeat> {
  if (!belfry.agentsJoin) throw new BelfryError('no_agents', `${belfry.name} does not take agents`);
  return agentCall(belfry, `${belfry.agentsJoin.api.replace(/\/$/, '')}/me`, {}, sign, opts);
}
