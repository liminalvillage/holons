// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import { signerFromSecretKey } from '@holons/core/holosphere';
import { blobHash } from '@holons/core/media';
import { JPEG_BYTES, PNG_BYTES } from '../testing.js';
import { hostInboundDocument, hostInboundImage } from './inbound.js';
import { resolveReply, resolveReplyImage } from './resolve.js';
import { TurnMedia } from './turnMedia.js';
import { runChatUiTool } from './uiTools.js';

const SERVERS = 'https://blossom.holons.io';
const PIC = 'https://blossom.holons.io/abc.png';

function okResponse(bytes: Uint8Array, headers: Record<string, string> = {}) {
  return new Response(bytes as unknown as BodyInit, { status: 200, headers });
}

describe('TurnMedia', () => {
  it('only attaches pictures the turn saw', () => {
    const m = new TurnMedia();
    expect(m.attach(PIC)).toMatchObject({ ok: false });
    m.observeToolResult(
      JSON.stringify({ task: { id: 't1', title: 'Gate', picture: PIC } })
    );
    expect(m.attach('t1')).toEqual({ ok: true, picture: PIC });
    expect(m.attach('gate')).toEqual({ ok: true, picture: PIC }); // by title, case-insensitive
    expect(m.images()).toEqual([{ kind: 'url', url: PIC }]); // not duplicated
  });

  it('auto-attaches only a single-record picture', () => {
    const one = new TurnMedia();
    one.observeToolResult(
      JSON.stringify({
        id: 't1',
        title: 'Gate',
        picture: PIC,
        participants: [{ id: '1', first_name: 'A' }],
      })
    );
    expect(one.images()).toEqual([{ kind: 'url', url: PIC }]);

    const list = new TurnMedia();
    list.observeToolResult(
      JSON.stringify([
        { id: 't1', title: 'Gate', picture: PIC },
        { id: 't2', title: 'Beans' },
      ])
    );
    expect(list.images()).toEqual([]);

    const two = new TurnMedia();
    two.observeToolResult(
      JSON.stringify({ id: 't1', title: 'a', picture: PIC })
    );
    two.observeToolResult(
      JSON.stringify({
        id: 't2',
        title: 'b',
        picture: 'https://blossom.holons.io/x.jpg',
      })
    );
    expect(two.images()).toEqual([]);
  });

  it('never shows Telegram-only file ids, ignores non-JSON results', () => {
    const m = new TurnMedia();
    m.observeToolResult('Created the task.');
    m.observeToolResult(
      JSON.stringify({
        id: 't1',
        title: 'Gate',
        picture: 'AgACAgQAAyEFAAMBCIaEhgAD',
      })
    );
    expect(m.attach('t1')).toMatchObject({ ok: false });
    expect(m.images()).toEqual([]);
  });

  it("lets the member's own photo be shown back, but never auto-attaches it", () => {
    const m = new TurnMedia();
    m.addInbound(PIC);
    expect(m.images()).toEqual([]);
    expect(m.attach(PIC)).toMatchObject({ ok: true });
  });

  it('caps images per reply', () => {
    const m = new TurnMedia();
    for (let i = 0; i < 4; i++)
      expect(m.addRendered(PNG_BYTES, 'image/png')).toBe(true);
    expect(m.addRendered(PNG_BYTES, 'image/png')).toBe(false);
  });
});

describe('runChatUiTool', () => {
  it('renders QR codes and refuses oversized text', async () => {
    const m = new TurnMedia();
    const ok = await runChatUiTool(
      {
        id: '1',
        name: 'send_qr_code',
        input: { text: 'https://dashboard.holons.io/h/' },
      },
      m
    );
    expect(ok.isError).toBe(false);
    const [img] = m.images();
    expect(img.kind).toBe('bytes');
    if (img.kind === 'bytes')
      expect(Array.from(img.bytes.slice(0, 4))).toEqual([
        0x89, 0x50, 0x4e, 0x47,
      ]);
    const big = await runChatUiTool(
      { id: '2', name: 'send_qr_code', input: { text: 'x'.repeat(2000) } },
      m
    );
    expect(big.isError).toBe(true);
  });
});

describe('resolveReplyImage (media guard)', () => {
  it('fetches allowed hosts without following redirects', async () => {
    const fetchMock = vi.fn(async () => okResponse(PNG_BYTES));
    const r = await resolveReplyImage(
      { kind: 'url', url: PIC, caption: 'Gate' },
      { servers: SERVERS, fetch: fetchMock as unknown as typeof fetch }
    );
    expect(r).toEqual({
      ok: true,
      image: { bytes: PNG_BYTES, type: 'image/png', caption: 'Gate' },
    });
    expect((fetchMock.mock.calls[0] as unknown[])[1]).toMatchObject({
      redirect: 'error',
    });
  });

  it('never fetches other hosts', async () => {
    const fetchMock = vi.fn();
    for (const url of [
      'https://evil.example/x.png',
      'http://169.254.169.254/latest/meta-data',
      'http://localhost:8080/v1/about',
    ]) {
      const r = await resolveReplyImage(
        { kind: 'url', url },
        { servers: SERVERS, fetch: fetchMock as unknown as typeof fetch }
      );
      expect(r).toEqual({ ok: false, reason: 'host-not-allowed', link: url });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses non-images and oversized bodies', async () => {
    const html = vi.fn(async () =>
      okResponse(new TextEncoder().encode('<html>'))
    );
    expect(
      await resolveReplyImage(
        { kind: 'url', url: PIC },
        { servers: SERVERS, fetch: html as unknown as typeof fetch }
      )
    ).toMatchObject({ ok: false, reason: 'not-an-image' });
    const big = vi.fn(async () =>
      okResponse(PNG_BYTES, { 'content-length': '999999999' })
    );
    expect(
      await resolveReplyImage(
        { kind: 'url', url: PIC },
        { servers: SERVERS, fetch: big as unknown as typeof fetch }
      )
    ).toMatchObject({ ok: false, reason: 'too-large' });
    const stream = vi.fn(async () => okResponse(new Uint8Array(64).fill(0xff)));
    expect(
      await resolveReplyImage(
        { kind: 'url', url: PIC },
        {
          servers: SERVERS,
          fetch: stream as unknown as typeof fetch,
          maxBytes: 16,
        }
      )
    ).toMatchObject({ ok: false, reason: 'too-large' });
  });

  it('decodes inline pictures and checks rendered bytes', async () => {
    const uri = `data:image/jpeg;base64,${Buffer.from(JPEG_BYTES).toString('base64')}`;
    expect(
      await resolveReplyImage({ kind: 'inline', dataUri: uri })
    ).toMatchObject({ ok: true, image: { type: 'image/jpeg' } });
    expect(
      await resolveReplyImage({
        kind: 'bytes',
        bytes: new Uint8Array([1, 2, 3]),
        type: 'image/png',
      })
    ).toMatchObject({ ok: false });
  });

  it('falls back to a link under the text', async () => {
    const down = vi.fn(async () => new Response('', { status: 503 }));
    const out = await resolveReply(
      {
        text: 'Here it is.',
        images: [
          { kind: 'url', url: PIC },
          { kind: 'bytes', bytes: PNG_BYTES, type: 'image/png' },
        ],
      },
      { servers: SERVERS, fetch: down as unknown as typeof fetch }
    );
    expect(out.text).toBe(`Here it is.\n\n🖼 ${PIC}`);
    expect(out.images).toHaveLength(1);
  });
});

describe('hostInboundImage', () => {
  const signer = signerFromSecretKey('1'.repeat(64));

  it('uploads a real image to Blossom', async () => {
    const hash = blobHash(JPEG_BYTES);
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://blossom.holons.io/upload');
      expect(init?.method).toBe('PUT');
      return new Response(
        JSON.stringify({
          url: `https://blossom.holons.io/${hash}.jpg`,
          sha256: hash,
          size: JPEG_BYTES.length,
          type: 'image/jpeg',
        })
      );
    });
    const r = await hostInboundImage(JPEG_BYTES, {
      signer,
      servers: [SERVERS],
      fetch: fetchMock as unknown as typeof fetch,
    });
    expect(r).toEqual({
      ok: true,
      url: `https://blossom.holons.io/${hash}.jpg`,
      type: 'image/jpeg',
    });
  });

  it('refuses non-images and reports upload failures', async () => {
    const fetchMock = vi.fn(async () => new Response('nope', { status: 500 }));
    expect(
      await hostInboundImage(new TextEncoder().encode('hello'), {
        signer,
        fetch: fetchMock as unknown as typeof fetch,
      })
    ).toEqual({ ok: false, reason: 'not-an-image' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      await hostInboundImage(PNG_BYTES, {
        signer,
        servers: [SERVERS],
        fetch: fetchMock as unknown as typeof fetch,
      })
    ).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^upload-failed/),
    });
    expect(await hostInboundImage(PNG_BYTES, { signer: null })).toEqual({
      ok: false,
      reason: 'no-signer',
    });
  });
});

describe('hostInboundDocument', () => {
  const signer = signerFromSecretKey('1'.repeat(64));
  const PDF_BYTES = new TextEncoder().encode(
    '%PDF-1.7\n1 0 obj\n<<>>\nendobj\n'
  );

  it('uploads a PDF to Blossom and refuses anything else', async () => {
    const hash = blobHash(PDF_BYTES);
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>)['Content-Type']).toBe(
        'application/pdf'
      );
      return new Response(
        JSON.stringify({
          url: `https://blossom.holons.io/${hash}.pdf`,
          sha256: hash,
          size: PDF_BYTES.length,
          type: 'application/pdf',
        })
      );
    });
    expect(
      await hostInboundDocument(PDF_BYTES, {
        signer,
        servers: [SERVERS],
        fetch: fetchMock as unknown as typeof fetch,
      })
    ).toEqual({
      ok: true,
      url: `https://blossom.holons.io/${hash}.pdf`,
      type: 'application/pdf',
    });
    expect(
      await hostInboundDocument(new TextEncoder().encode('MZ not a pdf'), {
        signer,
        fetch: fetchMock as unknown as typeof fetch,
      })
    ).toEqual({ ok: false, reason: 'not-a-document' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
