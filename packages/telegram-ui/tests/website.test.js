// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /website (src/Website.js): the group's site settings, changed only by the
// chat's admins, and only where the bot's word counts.

import { describe, it, expect, afterEach } from 'vitest';
import { bytesToHex } from 'nostr-tools/utils';
import { generateSecretKey } from 'nostr-tools/pure';
import { createHoloSphere } from '@holons/core/holosphere';
import { readHolonSettings } from '@holons/core/settings';
import { normalizeSiteSettings } from '@holons/core/site';
import Website, { parseWebsiteArgs } from '../src/Website.js';

const GROUP = '-1009990001';
let open = [];
afterEach(async () => {
  for (const hs of open) await hs.close();
  open = [];
});

function sphere() {
  const hs = createHoloSphere({
    appName: 'website-bot-test',
    privateKey: bytesToHex(generateSecretKey()),
    store: { adapter: 'memory' },
    enforce: false,
  });
  hs.publishNostrEvents = () => {};
  open.push(hs);
  return hs;
}

function ctx(text, { chat = GROUP } = {}) {
  const said = [];
  return {
    said,
    chat: { id: chat },
    from: { id: 7 },
    message: { text },
    reply: async m => said.push(m),
    replyWithHTML: async (m, extra) => said.push({ html: m, extra }),
    answerCbQuery: async m => said.push(m),
    editMessageText: async (m, extra) => said.push({ edited: m, extra }),
  };
}

function website(hs, { admin = true, speaks = true } = {}) {
  const w = new Website(null, hs, null, {
    isAdmin: async () => admin,
    origin: 'https://hubs.example/',
  });
  w.canWrite = async () => speaks;
  return w;
}

const siteOf = async hs =>
  normalizeSiteSettings(await readHolonSettings(hs, GROUP));

describe('parseWebsiteArgs', () => {
  it('reads the verb and its value, with off clearing it', () => {
    expect(parseWebsiteArgs('/website')).toEqual({ verb: '', value: '' });
    expect(
      parseWebsiteArgs('/website@HolonsBot chat https://t.me/+AbCd123')
    ).toEqual({ verb: 'chat', value: 'https://t.me/+AbCd123' });
    expect(parseWebsiteArgs('/website Meeting off')).toEqual({
      verb: 'meeting',
      value: '',
    });
  });
});

describe('/website', () => {
  it('publishes the hosted page when an admin presses Publish', async () => {
    const hs = sphere();
    const c = ctx('');
    await website(hs).toggle(c, true);
    expect((await siteOf(hs)).url).toBe(`https://hubs.example/s/${GROUP}`);
    expect(c.said.some(m => m?.edited?.includes('Published'))).toBe(true);
  });

  it('sets the chat and the meeting place, and clears them with off', async () => {
    const hs = sphere();
    const w = website(hs);
    await w.command(ctx('/website chat @holons_test_group'));
    await w.command(ctx('/website meeting Winter-Fair'));
    expect(await siteOf(hs)).toMatchObject({
      chat: 'https://t.me/holons_test_group',
      meeting: 'winter-fair',
    });
    await w.command(ctx('/website chat off'));
    expect((await siteOf(hs)).chat).toBeUndefined();
  });

  it('refuses a bot start link as the chat, and writes nothing', async () => {
    const hs = sphere();
    const c = ctx('/website chat https://t.me/HolonsBot?start=claim_x');
    await website(hs).command(c);
    expect(c.said[0]).toMatch(/invite link/);
    expect((await siteOf(hs)).chat).toBeUndefined();
  });

  it('changes nothing for a member who is not an admin', async () => {
    const hs = sphere();
    const c = ctx('/website meeting winter-fair');
    await website(hs, { admin: false }).command(c);
    expect(c.said[0]).toMatch(/Only admins/);
    expect((await siteOf(hs)).meeting).toBeUndefined();
  });

  it('changes nothing where the bot cannot speak for the group', async () => {
    const hs = sphere();
    const c = ctx('/website meeting winter-fair');
    await website(hs, { speaks: false }).command(c);
    expect(c.said[0]).toMatch(/cannot speak/);
    expect((await siteOf(hs)).meeting).toBeUndefined();
  });

  it('shows the state, with the button only for an admin', async () => {
    const hs = sphere();
    const admin = ctx('/website');
    await website(hs).command(admin);
    expect(admin.said[0].html).toContain('Not published');
    expect(admin.said[0].extra.reply_markup).toBeDefined();
    const member = ctx('/website');
    await website(hs, { admin: false }).command(member);
    expect(member.said[0].extra.reply_markup).toBeUndefined();
  });

  it('answers in a private chat that it works in the group', async () => {
    const c = ctx('/website', { chat: '12345' });
    await website(sphere()).command(c);
    expect(c.said[0]).toMatch(/in the group/);
  });
});
