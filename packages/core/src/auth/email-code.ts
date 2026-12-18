// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Email sign-in by a short code: the person types an address, receives six
// digits, and types them back into the page that asked.
//
// A code, not a link (magic-link.ts), where the page that asked is not the
// browser a link would open in: a phone app signs in inside an in-app browser
// tab, and the mail app opens links in the phone's own browser, which holds
// none of that tab's state. A code also crosses devices (read it on the
// phone, type it on the laptop) and a mail scanner cannot spend it.
//
// Nothing is stored to start one. The page holds a TICKET:
//
//   ticket = base64url(JSON payload) "." base64url(HMAC(k, domain "." payload))
//   payload.h = HMAC(k, nonce "." email "." code)      — never the code
//   k = HMAC(server secret, "holons-email-code-v1")
//
// so a ticket cannot be forged, tells nothing about its code, and — the MAC
// key being the server's — cannot be searched offline for the six digits.
// What the server must remember is small and is the caller's job
// (`SessionRevocationStore.consume`): the wrong guesses spent on a ticket
// (`EMAIL_CODE_ATTEMPTS`) and that it was used.

import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, randomBytes } from '@noble/hashes/utils';
import { normalizeEmail } from './magic-link.js';
import type { EmailMessage } from '../notifications/email.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
const DOMAIN = 'holons-email-code-v1';

/** A code lives ten minutes. */
export const EMAIL_CODE_TTL_S = 10 * 60;
/** Guesses a ticket takes before it is dead (the right one included). */
export const EMAIL_CODE_ATTEMPTS = 5;
/** Digits in a code. */
export const EMAIL_CODE_DIGITS = 6;

export interface EmailCodeTicket {
  v: 1;
  email: string;
  /** Unix seconds. */
  exp: number;
  /** Names this ticket in the store (attempts, single use). */
  nonce: string;
  /** hex HMAC over nonce, email and the code. */
  h: string;
}

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
}

const keyOf = (secret: string) => hmac(sha256, enc.encode(secret), enc.encode(DOMAIN));
const ticketMac = (secret: string, body: string) => hmac(sha256, keyOf(secret), enc.encode(`${DOMAIN}.${body}`));
const codeMac = (secret: string, nonce: string, email: string, code: string) =>
  bytesToHex(hmac(sha256, keyOf(secret), enc.encode(`${DOMAIN}.code.${nonce}.${email}.${code}`)));

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

/** Six digits, each equally likely (bytes that would skew the draw are thrown away). */
export function newEmailCode(random: (n: number) => Uint8Array = randomBytes): string {
  let out = '';
  while (out.length < EMAIL_CODE_DIGITS) {
    for (const b of random(EMAIL_CODE_DIGITS * 2)) {
      if (b >= 250) continue; // 250 = 25 × 10: every digit as likely as the next
      out += String(b % 10);
      if (out.length === EMAIL_CODE_DIGITS) break;
    }
  }
  return out;
}

/** What a person typed, as a code: digits only (spaces and dashes are how people copy them), or null. */
export function normalizeEmailCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 32) return null;
  const digits = raw.replace(/[\s-]/g, '');
  return new RegExp(`^\\d{${EMAIL_CODE_DIGITS}}$`).test(digits) ? digits : null;
}

/** Start a sign-in by code: the code to mail, and the ticket for the page that asked. */
export function startEmailCode(opts: {
  email: string;
  secret: string;
  now?: number;
  ttlS?: number;
  random?: (n: number) => Uint8Array;
}): { code: string; ticket: string; email: string; expiresAt: number } {
  if (!opts.secret) throw new Error('startEmailCode: a secret is required');
  const email = normalizeEmail(opts.email);
  if (!email) throw new Error('startEmailCode: invalid email');
  const random = opts.random ?? randomBytes;
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const code = newEmailCode(random);
  const nonce = b64url(random(16));
  const payload: EmailCodeTicket = {
    v: 1,
    email,
    exp: now + (opts.ttlS ?? EMAIL_CODE_TTL_S),
    nonce,
    h: codeMac(opts.secret, nonce, email, code),
  };
  const body = b64url(enc.encode(JSON.stringify(payload)));
  return { code, ticket: `${body}.${b64url(ticketMac(opts.secret, body))}`, email, expiresAt: payload.exp };
}

export type EmailCodeTicketVerdict =
  | { ok: true; ticket: EmailCodeTicket }
  | { ok: false; reason: 'malformed' | 'bad-signature' | 'expired' };

/** Check a ticket's signature and expiry (not the code). */
export function verifyEmailCodeTicket(ticket: unknown, opts: { secret: string; now?: number }): EmailCodeTicketVerdict {
  if (typeof ticket !== 'string' || ticket.length > 2048) return { ok: false, reason: 'malformed' };
  const parts = ticket.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };
  let mac: Uint8Array;
  try {
    mac = fromB64url(parts[1]);
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!opts.secret || !equalBytes(mac, ticketMac(opts.secret, parts[0]))) return { ok: false, reason: 'bad-signature' };
  let t: EmailCodeTicket;
  try {
    t = JSON.parse(dec.decode(fromB64url(parts[0])));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (
    t?.v !== 1 ||
    normalizeEmail(t.email) !== t.email ||
    typeof t.exp !== 'number' ||
    typeof t.nonce !== 'string' ||
    !t.nonce ||
    !/^[0-9a-f]{64}$/.test(String(t.h))
  ) {
    return { ok: false, reason: 'malformed' };
  }
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (now >= t.exp) return { ok: false, reason: 'expired' };
  return { ok: true, ticket: t };
}

/** Is `code` the one this (already verified) ticket was made with? Constant time. */
export function emailCodeMatches(ticket: EmailCodeTicket, code: unknown, secret: string): boolean {
  const digits = normalizeEmailCode(code);
  if (!digits || !secret) return false;
  return equalBytes(enc.encode(codeMac(secret, ticket.nonce, ticket.email, digits)), enc.encode(ticket.h));
}

export type EmailCodeLanguage = 'en' | 'it' | 'es';

const WORDS: Record<EmailCodeLanguage, { subject: (app: string, code: string) => string; lead: (app: string) => string; life: (m: number) => string; ignore: string }> = {
  en: {
    subject: (app, code) => `${code} is your ${app} sign-in code`,
    lead: (app) => `Your sign-in code for ${app}:`,
    life: (m) => `It works once and expires in ${m} minutes. Type it into the page that asked for it.`,
    ignore: 'If you did not ask to sign in, ignore this email. Whoever types this code signs in as you, so give it to no one: nobody from Holons will ever ask you for it.',
  },
  it: {
    subject: (app, code) => `${code} è il tuo codice di accesso a ${app}`,
    lead: (app) => `Il tuo codice di accesso a ${app}:`,
    life: (m) => `Funziona una volta sola e scade tra ${m} minuti. Scrivilo nella pagina che te l'ha chiesto.`,
    ignore: "Se non hai chiesto di accedere, ignora questa email. Chi scrive questo codice accede come te, quindi non darlo a nessuno: nessuno di Holons te lo chiederà mai.",
  },
  es: {
    subject: (app, code) => `${code} es tu código de acceso a ${app}`,
    lead: (app) => `Tu código de acceso a ${app}:`,
    life: (m) => `Funciona una sola vez y caduca en ${m} minutos. Escríbelo en la página que te lo pidió.`,
    ignore: 'Si no has pedido acceder, ignora este correo. Quien escribe este código accede como tú, así que no se lo des a nadie: nadie de Holons te lo pedirá nunca.',
  },
};

/** The language to write to someone in, from what their browser asked for. */
export function emailCodeLanguage(raw: unknown): EmailCodeLanguage {
  const two = String(raw ?? '').trim().toLowerCase().slice(0, 2);
  return two === 'it' || two === 'es' ? two : 'en';
}

/**
 * The email that carries a code. The code leads the subject, so it can be
 * read off a notification without opening the mail. No link: there is
 * nothing in it to click, so nothing in a forged copy to click either.
 */
export function emailCodeEmail(opts: { code: string; appName?: string; ttlS?: number; lang?: EmailCodeLanguage }): Omit<EmailMessage, 'to'> {
  const app = opts.appName || 'Holons';
  const w = WORDS[opts.lang ?? 'en'];
  const minutes = Math.round((opts.ttlS ?? EMAIL_CODE_TTL_S) / 60);
  const spaced = `${opts.code.slice(0, 3)} ${opts.code.slice(3)}`;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return {
    subject: w.subject(app, opts.code),
    text: `${w.lead(app)}\n\n    ${spaced}\n\n${w.life(minutes)}\n\n${w.ignore}`,
    html:
      `<p>${esc(w.lead(app))}</p>` +
      `<p style="font-size:28px;font-weight:700;letter-spacing:4px;font-family:ui-monospace,Menlo,monospace">${esc(spaced)}</p>` +
      `<p>${esc(w.life(minutes))}</p>` +
      `<p style="color:#666">${esc(w.ignore)}</p>`,
  };
}
