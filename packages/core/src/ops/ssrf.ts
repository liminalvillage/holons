// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// SSRF guard for server routes that fetch a caller-influenced URL.
//
// Server-side only (uses node:net / node:dns). A URL is accepted only when
//   1. its scheme is on the allow-list,
//   2. it carries no credentials and uses an allowed port,
//   3. its host is not a private / loopback / link-local / reserved address —
//      checked on literal IPs AND on every address the name resolves to, and
//   4. every redirect hop passes the same checks (redirects are followed by
//      hand, never by fetch).
// Responses are bounded in time and size.
//
// Residual risk: fetch() re-resolves the name after our check, so a hostile
// DNS server can still rebind between check and connect. Egress firewall
// rules (block RFC1918/metadata ranges from the app host) remain the
// defence in depth; see docs/runbooks/operations.md.

import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

export class SsrfError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
    this.name = 'SsrfError';
  }
}

/** True for any IPv4 address that is not publicly routable. */
function isPrivateV4(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = p as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

/** Expand an IPv6 literal to 8 16-bit groups (null when malformed). */
function expandV6(ip: string): number[] | null {
  let s = ip.toLowerCase().split('%')[0]!;
  // Embedded IPv4 tail (::ffff:1.2.3.4)
  const tail = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const v4 = tail[1]!.split('.').map(Number);
    if (v4.length !== 4 || v4.some((n) => n > 255)) return null;
    s =
      s.slice(0, -tail[1]!.length) +
      (v4[0]! * 256 + v4[1]!).toString(16) +
      ':' +
      (v4[2]! * 256 + v4[3]!).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  const nums = groups.map((g) => parseInt(g, 16));
  if (nums.length !== 8 || nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return nums;
}

function isPrivateV6(ip: string): boolean {
  const g = expandV6(ip);
  if (!g) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
  if (g.every((n) => n === 0)) return true; // ::
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) return true;
  const embedV4 = `${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`;
  // ::ffff:a.b.c.d (mapped), ::a.b.c.d (compat), 64:ff9b::/96 (NAT64)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) {
    return isPrivateV4(embedV4);
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isPrivateV4(embedV4);
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((g0 & 0xff00) === 0xff00) return true; // multicast
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // documentation
  if (g0 === 0x2002) return isPrivateV4(`${g1 >> 8}.${g1 & 255}.${g2 >> 8}.${g2 & 255}`); // 6to4
  return false;
}

/** True when `ip` (v4 or v6 literal) is not a publicly routable address. */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return isPrivateV4(ip);
  if (kind === 6) return isPrivateV6(ip);
  return true; // not an IP at all — never treat as public
}

export type Resolver = (hostname: string) => Promise<string[]>;

const defaultResolver: Resolver = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map((a) => a.address);

export interface UrlGuardOptions {
  /** Allowed URL schemes, with trailing colon. Default `['https:', 'http:']`. */
  schemes?: string[];
  /** Allowed ports (empty string = scheme default). Default: 80/443/default. */
  ports?: string[];
  /** DNS resolver (injectable for tests). */
  resolve?: Resolver;
  /**
   * Skip the address checks (scheme/credentials/port rules still apply). Only
   * for operator-configured upstreams (e.g. an internal bot server), never
   * for caller-supplied URLs.
   */
  allowPrivate?: boolean;
}

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa'];

/**
 * Validate `target` and return the parsed URL, or throw {@link SsrfError}.
 * `webcal:` is NOT rewritten here — callers map it to https first.
 */
export async function assertPublicUrl(target: string | URL, opts: UrlGuardOptions = {}): Promise<URL> {
  const schemes = opts.schemes ?? ['https:', 'http:'];
  const ports = opts.ports ?? ['', '80', '443'];
  const resolve = opts.resolve ?? defaultResolver;
  let url: URL;
  try {
    url = target instanceof URL ? new URL(target.toString()) : new URL(target);
  } catch {
    throw new SsrfError('Invalid url');
  }
  if (!schemes.includes(url.protocol)) throw new SsrfError(`Scheme ${url.protocol} not allowed`);
  if (url.username || url.password) throw new SsrfError('Credentials in url not allowed');
  if (!ports.includes(url.port)) throw new SsrfError(`Port ${url.port} not allowed`);

  const host = url.hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.$/, '');
  if (!host) throw new SsrfError('Missing host');
  if (opts.allowPrivate) return url;
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new SsrfError('Address not allowed', 403);
    return url;
  }
  if (host === 'localhost' || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new SsrfError('Host not allowed', 403);
  }
  let addrs: string[];
  try {
    addrs = await resolve(host);
  } catch {
    throw new SsrfError('Host could not be resolved', 502);
  }
  if (addrs.length === 0) throw new SsrfError('Host could not be resolved', 502);
  // ALL answers must be public: a mixed answer is a rebinding signal.
  if (addrs.some(isPrivateAddress)) throw new SsrfError('Address not allowed', 403);
  return url;
}

export interface SafeFetchOptions extends UrlGuardOptions {
  /** Max body bytes before aborting. Default 2 MiB. */
  maxBytes?: number;
  /** Total timeout in ms (covers redirects). Default 8000. */
  timeoutMs?: number;
  /** Max redirect hops. Default 3. */
  maxRedirects?: number;
  headers?: Record<string, string>;
  /** Injectable fetch (tests). */
  fetchImpl?: typeof fetch;
}

export interface SafeFetchResult {
  status: number;
  ok: boolean;
  url: string;
  contentType: string;
  body: Uint8Array;
}

/** fetch() with the URL guard on every hop plus time and size limits. */
export async function safeFetch(target: string | URL, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  const maxRedirects = opts.maxRedirects ?? 3;
  const doFetch = opts.fetchImpl ?? fetch;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 8000);
  let url = await assertPublicUrl(target, opts);

  for (let hop = 0; ; hop++) {
    let resp: Response;
    try {
      resp = await doFetch(url.toString(), { headers: opts.headers, redirect: 'manual', signal });
    } catch (e) {
      throw new SsrfError(`Upstream fetch failed: ${(e as Error)?.message ?? 'unknown'}`, 502);
    }
    if (resp.status >= 300 && resp.status < 400 && resp.headers.get('location')) {
      if (hop >= maxRedirects) throw new SsrfError('Too many redirects', 502);
      const next = new URL(resp.headers.get('location')!, url);
      url = await assertPublicUrl(next, opts);
      continue;
    }
    const declared = Number(resp.headers.get('content-length') ?? 0);
    if (declared > maxBytes) throw new SsrfError('Upstream response too large', 413);
    const body = await readCapped(resp, maxBytes);
    return {
      status: resp.status,
      ok: resp.ok,
      url: url.toString(),
      contentType: resp.headers.get('content-type') ?? '',
      body,
    };
  }
}

async function readCapped(resp: Response, maxBytes: number): Promise<Uint8Array> {
  if (!resp.body) return new Uint8Array(0);
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new SsrfError('Upstream response too large', 413);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}
