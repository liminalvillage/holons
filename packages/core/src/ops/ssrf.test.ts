// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { assertPublicUrl, isPrivateAddress, safeFetch, SsrfError } from './ssrf.js';

const pub = async () => ['93.184.216.34'];

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '64:ff9b::a00:1',
    'ff02::1',
    'not-an-ip',
  ])('blocks %s', (ip) => expect(isPrivateAddress(ip)).toBe(true));

  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])('allows %s', (ip) =>
    expect(isPrivateAddress(ip)).toBe(false),
  );
});

describe('assertPublicUrl', () => {
  it('accepts a public https host', async () => {
    expect((await assertPublicUrl('https://example.com/a.ics', { resolve: pub })).hostname).toBe('example.com');
  });

  it('rejects bad schemes, credentials and ports', async () => {
    await expect(assertPublicUrl('file:///etc/passwd', { resolve: pub })).rejects.toThrow(SsrfError);
    await expect(assertPublicUrl('ftp://example.com', { resolve: pub })).rejects.toThrow(/Scheme/);
    await expect(assertPublicUrl('https://u:p@example.com', { resolve: pub })).rejects.toThrow(/Credentials/);
    await expect(assertPublicUrl('http://example.com:6379', { resolve: pub })).rejects.toThrow(/Port/);
    await expect(assertPublicUrl('nonsense', { resolve: pub })).rejects.toThrow(/Invalid/);
  });

  it('rejects literal private hosts incl. encoded forms', async () => {
    for (const u of [
      'http://127.0.0.1/',
      'http://[::1]/',
      'http://169.254.169.254/latest',
      'http://2130706433/',
      'http://0x7f.1/',
      'http://localhost/',
      'http://foo.internal/',
    ]) {
      await expect(assertPublicUrl(u, { resolve: pub })).rejects.toThrow(SsrfError);
    }
  });

  it('rejects names that RESOLVE to private addresses (also mixed answers)', async () => {
    await expect(assertPublicUrl('https://evil.test', { resolve: async () => ['10.0.0.5'] })).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      assertPublicUrl('https://evil.test', { resolve: async () => ['93.184.216.34', '127.0.0.1'] }),
    ).rejects.toThrow(SsrfError);
  });

  it('allowPrivate skips address checks but keeps scheme rules', async () => {
    expect((await assertPublicUrl('http://10.0.0.5/x', { allowPrivate: true })).hostname).toBe('10.0.0.5');
    await expect(assertPublicUrl('file:///x', { allowPrivate: true })).rejects.toThrow(/Scheme/);
  });

  it('reports unresolvable hosts as 502', async () => {
    await expect(
      assertPublicUrl('https://nx.test', {
        resolve: async () => {
          throw new Error('ENOTFOUND');
        },
      }),
    ).rejects.toMatchObject({ status: 502 });
  });
});

describe('safeFetch', () => {
  const ok = (body: string, init: ResponseInit = {}) => new Response(body, init);

  it('returns the body and content type', async () => {
    const r = await safeFetch('https://example.com/x', {
      resolve: pub,
      fetchImpl: async () => ok('hi', { headers: { 'content-type': 'text/plain' } }),
    });
    expect(new TextDecoder().decode(r.body)).toBe('hi');
    expect(r.contentType).toBe('text/plain');
  });

  it('re-checks every redirect hop', async () => {
    const fetchImpl = async () =>
      new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } });
    await expect(safeFetch('https://example.com', { resolve: pub, fetchImpl })).rejects.toMatchObject({ status: 403 });
  });

  it('follows a bounded number of redirects', async () => {
    const fetchImpl = async () =>
      new Response(null, { status: 302, headers: { location: 'https://example.com/again' } });
    await expect(safeFetch('https://example.com', { resolve: pub, fetchImpl, maxRedirects: 2 })).rejects.toThrow(
      /redirects/,
    );
  });

  it('caps the body size (streamed and declared)', async () => {
    await expect(
      safeFetch('https://example.com', { resolve: pub, maxBytes: 4, fetchImpl: async () => ok('0123456789') }),
    ).rejects.toMatchObject({ status: 413 });
    await expect(
      safeFetch('https://example.com', {
        resolve: pub,
        maxBytes: 4,
        fetchImpl: async () => ok('0123456789', { headers: { 'content-length': '10' } }),
      }),
    ).rejects.toMatchObject({ status: 413 });
  });
});
