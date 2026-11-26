// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// PII / secret scrubbing for anything leaving the process (error reports,
// logs). Conservative: redact by key name and by value shape.

const SENSITIVE_KEY =
  /(authorization|cookie|set-cookie|token|secret|password|passwd|nsec|privkey|private|api[-_]?key|jwt|session|email|phone|x-forwarded-for|x-real-ip|^ip$)/i;

const VALUE_PATTERNS: Array<[RegExp, string]> = [
  [/nsec1[023456789acdefghjklmnpqrstuvwxyz]{20,}/gi, '[nsec]'],
  [/\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g, '[bot-token]'],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[api-key]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[jwt]'],
  [/\b[0-9a-f]{64}\b/gi, '[hex64]'], // raw secret keys / hashes
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]'],
];

/** Redact secret-shaped substrings. */
export function scrubString(s: string): string {
  let out = s;
  for (const [re, rep] of VALUE_PATTERNS) out = out.replace(re, rep);
  return out;
}

/** Drop the query string and fragment (they carry tokens, file ids, urls). */
export function scrubUrl(u: string): string {
  const cut = u.search(/[?#]/);
  return scrubString(cut === -1 ? u : u.slice(0, cut));
}

/** Deep-copy `value` redacting sensitive keys and secret-shaped strings. */
export function scrubValue(value: unknown, depth = 0): unknown {
  if (value == null) return value;
  if (typeof value === 'string') return scrubString(value);
  if (typeof value !== 'object') return value;
  if (depth > 6) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => scrubValue(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEY.test(k) ? '[redacted]' : scrubValue(v, depth + 1);
  }
  return out;
}
