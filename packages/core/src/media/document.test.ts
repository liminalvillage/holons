// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { MAX_CHAT_DOCUMENT_BYTES, checkChatDocument, sniffDocumentType } from './document.js';

const bytes = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));

describe('chat documents', () => {
  it('knows a PDF by its first bytes, whatever it is called', () => {
    expect(sniffDocumentType(bytes('%PDF-1.7\n%âãÏÓ'))).toBe('application/pdf');
    expect(sniffDocumentType(bytes('\xef\xbb\xbf%PDF-1.4'))).toBe('application/pdf');
    expect(sniffDocumentType(bytes('\n%PDF-1.4'))).toBe('application/pdf');
    expect(sniffDocumentType(bytes('PK\x03\x04 a zip called report.pdf'))).toBe('');
    expect(sniffDocumentType(bytes('<html>%PDF-</html>'), 'text/html')).toBe('text/html');
    expect(sniffDocumentType(new Uint8Array())).toBe('');
  });

  it('takes a PDF under the cap and says why not otherwise', () => {
    expect(checkChatDocument(bytes('%PDF-1.7 …'))).toEqual({ ok: true, type: 'application/pdf' });
    expect(checkChatDocument(new Uint8Array())).toEqual({ ok: false, reason: 'empty' });
    expect(checkChatDocument(bytes('MZ an executable'))).toEqual({ ok: false, reason: 'not-a-document' });
    expect(checkChatDocument(bytes('%PDF-1.7 long'), { maxBytes: 4 })).toEqual({ ok: false, reason: 'too-large' });
    expect(MAX_CHAT_DOCUMENT_BYTES).toBe(16 * 1024 * 1024);
  });
});
