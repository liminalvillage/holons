// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import {
  ProfilePictures,
  isNoPicture,
  participantJid,
} from './profilePictures.js';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function setup(
  pictureUrl: (jid: string) => Promise<string | undefined>,
  opts: { now?: () => number } = {}
) {
  const fetchMock = vi.fn(
    async () => new Response(JPEG, { status: 200 })
  ) as unknown as typeof fetch;
  const host = vi.fn(async (bytes: Uint8Array) => ({
    ok: true as const,
    url: `https://blossom.example/${bytes.byteLength}.jpg`,
    type: 'image/jpeg',
  }));
  const urls = vi.fn(pictureUrl);
  const pics = new ProfilePictures({
    pictureUrl: urls,
    host,
    fetch: fetchMock,
    ttlMs: 1000,
    retryMs: 100,
    now: opts.now,
  });
  return {
    pics,
    host,
    fetch: fetchMock as unknown as ReturnType<typeof vi.fn>,
    urls,
  };
}

describe('profile pictures', () => {
  it('maps participant ids to JIDs', () => {
    expect(participantJid('111@lid')).toBe('111@lid');
    expect(participantJid('393331112223')).toBe('393331112223@s.whatsapp.net');
    expect(participantJid('weird')).toBeNull();
  });

  it('downloads the photo once, hosts it, and caches it for the TTL', async () => {
    let t = 0;
    const s = setup(async () => 'https://pps.whatsapp.net/v/a.jpg?oh=1', {
      now: () => t,
    });
    expect(await s.pics.get('111@lid')).toBe('https://blossom.example/7.jpg');
    expect(await s.pics.get('111@lid')).toBe('https://blossom.example/7.jpg');
    expect(s.urls).toHaveBeenCalledTimes(1);
    expect(s.urls).toHaveBeenCalledWith('111@lid');
    t = 5000; // stale: asks again; same CDN path → no re-download
    expect(await s.pics.get('111@lid')).toBe('https://blossom.example/7.jpg');
    expect(s.urls).toHaveBeenCalledTimes(2);
    expect(s.host).toHaveBeenCalledTimes(1);
  });

  it('treats a hidden or missing photo as none, quietly', async () => {
    const hidden = setup(async () => {
      throw Object.assign(new Error('not-authorized'), {
        output: { statusCode: 401 },
      });
    });
    expect(await hidden.pics.get('111@lid')).toBeNull();
    const none = setup(async () => undefined);
    expect(await none.pics.get('111@lid')).toBeNull();
    expect(none.host).not.toHaveBeenCalled();
    expect(isNoPicture(new Error('item-not-found'))).toBe(true);
    expect(isNoPicture(new Error('socket closed'))).toBe(false);
  });

  it('a network fault is "not known" and is not retried until retryMs', async () => {
    let t = 0;
    const s = setup(
      async () => {
        throw new Error('socket closed');
      },
      { now: () => t }
    );
    expect(await s.pics.get('111@lid')).toBeUndefined();
    expect(await s.pics.get('111@lid')).toBeUndefined();
    expect(s.urls).toHaveBeenCalledTimes(1);
    t = 500;
    await s.pics.get('111@lid');
    expect(s.urls).toHaveBeenCalledTimes(2);
  });
});
