// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { DEFAULT_SITE_ORIGIN, hostedSiteUrl, servesSite, siteEmbed, siteOrigin } from './hosting.js';

describe('hostedSiteUrl', () => {
  it('puts the holon under /s on the deploy', () => {
    expect(hostedSiteUrl('https://dashboard.holons.io', '-1001234')).toBe('https://dashboard.holons.io/s/-1001234');
  });

  it('ignores a trailing slash on the origin', () => {
    expect(hostedSiteUrl('https://dashboard.holons.io/', 'abc')).toBe('https://dashboard.holons.io/s/abc');
  });

  it('keeps an id with odd characters inside its path segment', () => {
    expect(hostedSiteUrl('https://x.org', 'a/b')).toBe('https://x.org/s/a%2Fb');
  });
});

describe('servesSite', () => {
  it('serves only a holon whose ambassadors published an address', () => {
    expect(servesSite({ url: 'https://example.org' })).toBe(true);
    expect(servesSite({})).toBe(false);
    expect(servesSite({ url: '' })).toBe(false);
    expect(servesSite(null)).toBe(false);
  });
});

describe('siteEmbed', () => {
  it('gives the page and a snippet with its script and llms link', () => {
    const e = siteEmbed('https://dashboard.holons.io/s/abc/');
    expect(e.page).toBe('https://dashboard.holons.io/s/abc');
    expect(e.snippet).toContain('<script src="https://dashboard.holons.io/s/abc/holon-site.js"></script>');
    expect(e.snippet).toContain('href="https://dashboard.holons.io/s/abc/llms.txt"');
    expect(e.snippet).toContain('<holon-site show="programme"></holon-site>');
  });
});

describe('siteOrigin', () => {
  it('takes SITE_ORIGIN without its trailing slash, else the default', () => {
    expect(siteOrigin({ SITE_ORIGIN: 'https://hubs.example/' })).toBe('https://hubs.example');
    expect(siteOrigin({ SITE_ORIGIN: '  ' })).toBe(DEFAULT_SITE_ORIGIN);
    expect(siteOrigin()).toBe(DEFAULT_SITE_ORIGIN);
  });
});
