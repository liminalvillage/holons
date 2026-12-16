// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The website tools over a real local instance: an in-memory store,
// publishing stubbed. The holon has no founding log, so the key's word counts.
import { describe, expect, it } from 'vitest';
import { createHoloSphere, signerFromSecretKey } from '@holons/core/holosphere';
import { registerSiteTools } from './site.js';
import type { ToolDeps } from './index.js';

type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;

const H = '-1009990002';

function setup() {
  const sk = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const hs = createHoloSphere({ appName: 'mcp-site-test', privateKey: sk, store: { adapter: 'memory' }, enforce: false });
  (hs as unknown as { publishNostrEvents: () => void }).publishNostrEvents = () => {};
  const tools = new Map<string, Handler>();
  const server = { registerTool: (name: string, _def: unknown, run: Handler) => tools.set(name, run) };
  const deps: ToolDeps = { getHoloSphere: async () => hs, resolveActor: () => ({ id: '7' }) as never, getSigner: () => signerFromSecretKey(sk) };
  registerSiteTools(server as never, deps);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await tools.get(name)!(args);
    return { error: !!r.isError, body: JSON.parse(r.content[0].text) };
  };
  return { call, close: () => hs.close() };
}

describe('site tools', () => {
  it('publishes the hosted page and reads it back with the snippet', async () => {
    const { call, close } = setup();
    try {
      expect((await call('site_settings_get', { holon: H })).body.published).toBe(false);
      const saved = await call('site_settings_save', { holon: H, publish: true, chat: '@holons_test_group', meeting: 'Winter-Fair' });
      expect(saved.error).toBe(false);
      const got = (await call('site_settings_get', { holon: H })).body;
      expect(got.published).toBe(true);
      expect(got.site).toMatchObject({ url: got.hosted.page, chat: 'https://t.me/holons_test_group', meeting: 'winter-fair' });
      expect(got.hosted.page).toMatch(new RegExp(`/s/${H}$`));
      expect(got.hosted.snippet).toContain('<holon-site');
      await call('site_settings_save', { holon: H, publish: false });
      expect((await call('site_settings_get', { holon: H })).body.published).toBe(false);
    } finally {
      await close();
    }
  });

  it('refuses a bot start link as the chat, and an empty change', async () => {
    const { call, close } = setup();
    try {
      expect((await call('site_settings_save', { holon: H, chat: 'https://t.me/SomeBot?start=claim_x' })).error).toBe(true);
      expect((await call('site_settings_save', { holon: H })).error).toBe(true);
      expect((await call('site_settings_save', { holon: H, publish: true, url: 'https://x.org' })).error).toBe(true);
    } finally {
      await close();
    }
  });
});
