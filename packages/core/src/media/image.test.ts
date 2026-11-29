// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import { CHAT_IMAGE_TYPES, MAX_CHAT_IMAGE_BYTES, checkChatImage, isMediaServerUrl, recordPictures, sniffImageType } from './index.js';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38]);

describe('sniffImageType / checkChatImage', () => {
  it('names images by magic bytes', () => {
    expect(sniffImageType(JPEG)).toBe('image/jpeg');
    expect(sniffImageType(PNG)).toBe('image/png');
    expect(sniffImageType(WEBP)).toBe('image/webp');
    expect(sniffImageType(GIF)).toBe('image/gif');
    expect(sniffImageType(new Uint8Array([1, 2]), 'x/y')).toBe('x/y');
  });

  it('accepts only known image bytes under the cap', () => {
    expect(checkChatImage(PNG)).toEqual({ ok: true, type: 'image/png' });
    expect(checkChatImage(new Uint8Array())).toEqual({ ok: false, reason: 'empty' });
    expect(checkChatImage(new TextEncoder().encode('<svg/>'))).toEqual({ ok: false, reason: 'not-an-image' });
    expect(checkChatImage(JPEG, { maxBytes: 3 })).toEqual({ ok: false, reason: 'too-large' });
    expect(MAX_CHAT_IMAGE_BYTES).toBeGreaterThan(1024 * 1024);
    expect(CHAT_IMAGE_TYPES).not.toContain('image/svg+xml');
  });
});

describe('isMediaServerUrl (SSRF guard)', () => {
  const servers = 'https://blossom.holons.io, http://localhost:3000/';
  it('admits only the configured origins', () => {
    expect(isMediaServerUrl('https://blossom.holons.io/abc.jpg', servers)).toBe(true);
    expect(isMediaServerUrl('http://localhost:3000/abc', servers)).toBe(true);
    expect(isMediaServerUrl('https://blossom.holons.io/x')).toBe(true); // default server
  });
  it('refuses everything else', () => {
    expect(isMediaServerUrl('https://evil.example/abc.jpg', servers)).toBe(false);
    expect(isMediaServerUrl('http://blossom.holons.io/abc.jpg', servers)).toBe(false); // scheme differs
    expect(isMediaServerUrl('https://blossom.holons.io.evil.example/a', servers)).toBe(false);
    expect(isMediaServerUrl('http://localhost:3001/abc', servers)).toBe(false); // port differs
    expect(isMediaServerUrl('https://user:pw@blossom.holons.io/a', servers)).toBe(false);
    expect(isMediaServerUrl('http://169.254.169.254/latest', servers)).toBe(false);
    expect(isMediaServerUrl('file:///etc/passwd', servers)).toBe(false);
    expect(isMediaServerUrl('not a url', servers)).toBe(false);
    expect(isMediaServerUrl(42, servers)).toBe(false);
  });
});

describe('recordPictures', () => {
  it('finds pictures on records, nested and de-duplicated', () => {
    const value = {
      success: true,
      task: { id: 't1', title: 'Fix the gate', picture: 'https://blossom.holons.io/a.jpg' },
      list: [
        { id: 'o1', name: 'Bike', picture: 'https://blossom.holons.io/b.png' },
        { id: 'o2', picture: '' },
        { id: 'o3', picture: 'https://blossom.holons.io/a.jpg' },
      ],
    };
    expect(recordPictures(value)).toEqual([
      { picture: 'https://blossom.holons.io/a.jpg', id: 't1', title: 'Fix the gate' },
      { picture: 'https://blossom.holons.io/b.png', id: 'o1', title: 'Bike' },
    ]);
  });
  it('respects the limit and ignores non-objects', () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ id: String(i), picture: `https://h/${i}.jpg` }));
    expect(recordPictures(many, 2)).toHaveLength(2);
    expect(recordPictures('https://h/x.jpg')).toEqual([]);
    expect(recordPictures(null)).toEqual([]);
  });
});
