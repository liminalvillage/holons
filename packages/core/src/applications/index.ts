// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/applications
 *
 * Applications — what a person sends through one of a holon's forms (Liminal
 * Village's `apply` on the web and with the bot, holons.io's `pilot`, any
 * other form a holon defines in @holons/core/forms). An application holds
 * an e-mail address and wellbeing answers, so the holon keeps it in its
 * `applications` lens SEALED: the lens is locked (see @holons/core/privacy)
 * with the holon itself as the audience, so its members read it and nobody
 * else does. `storeApplication` never writes in the clear: if the lens is not
 * private with a key this identity holds, it throws `ApplicationsNotSealedError`
 * before anything reaches the wire.
 *
 * The record's `data` uses the storage keys of the form's definition
 * (packages/telegram-ui/data/forms/<holon>/<form>.json, or the holon's own
 * `forms` lens): selections as option values
 * (a list for a multi-choice question, a string for a single choice) and an
 * "Other" answer's free text in `<key>_other`.
 */

import type { HoloSphere } from 'holosphere';
import { isLocked, lock } from '../privacy/audience.js';
import type { Scope } from '../privacy/types.js';
import { missingFields, parseAnswers, type FormDefinition } from '../forms/index.js';

export const APPLICATIONS_LENS = 'applications';
/** Liminal Village: the holon a bare `POST /applications` means. */
export const DEFAULT_APPLICATIONS_HOLON = '-1003864542239';
/** The largest web application accepted, serialized (relays cap events near 64 KB). */
export const MAX_APPLICATION_BYTES = 64 * 1024;

/**
 * The answers an applicant may put on their public profile (the DNA record
 * in their own holon, `<telegram id>/dna/<telegram id>`), when they say so.
 */
export const PROFILE_KEYS: readonly string[] = Object.freeze(['ikigai', 'linkedin']);

export type ApplicationData = Record<string, string | string[]>;

/** An application as the holon keeps it (web-born; the bot's own adds Telegram fields). */
export interface WebApplication {
  id: string;
  submittedAt: string;
  source: 'web';
  status: 'submitted';
  email: string;
  name: string;
  data: ApplicationData;
  /**
   * Present when the applicant asked for their ikigai and LinkedIn on their
   * public profile: the secret their `/start profile_<token>` link carries.
   * The web never knows their Telegram id, so the bot learns whose profile
   * it is only when they open that link. Dropped once redeemed.
   */
  profileClaim?: string;
  /** The form it answers (records stored before forms had ids answered `apply`). */
  form?: string;
  /** The form's revision when it was answered. */
  revision?: number;
}

export type ParseResult =
  | { ok: true; record: WebApplication }
  | { ok: false; status: 400 | 413; error: string };

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/** 16–43 base64url characters: at least 96 random bits, and short enough for a 64-character `/start` payload. */
const PROFILE_CLAIM_RE = /^[A-Za-z0-9_-]{16,43}$/;
/** The `/start` payload that redeems a profile claim: `profile_<token>`. */
export const PROFILE_CLAIM_PREFIX = 'profile_';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const bad = (error: string): Extract<ParseResult, { ok: false }> => ({ ok: false, status: 400, error });

type Envelope = Omit<WebApplication, 'data' | 'form' | 'revision'> & { data: Record<string, unknown> };

/** The checks every web application passes, whatever form it answers. */
function parseEnvelope(input: unknown): { ok: true; envelope: Envelope } | Extract<ParseResult, { ok: false }> {
  if (!isPlainObject(input)) return bad('the body must be a JSON object');
  let size: number;
  try {
    size = new TextEncoder().encode(JSON.stringify(input)).length;
  } catch {
    return bad('the body is not serializable');
  }
  if (size > MAX_APPLICATION_BYTES) return { ok: false, status: 413, error: `an application is at most ${MAX_APPLICATION_BYTES} bytes` };

  const { id, submittedAt, source, status, email, name, data, profileClaim } = input;
  if (typeof id !== 'string' || !ID_RE.test(id)) return bad('id must be 1–128 characters of A-Z a-z 0-9 . _ : -');
  if (typeof submittedAt !== 'string' || Number.isNaN(Date.parse(submittedAt))) return bad('submittedAt must be an ISO date');
  if (source !== 'web') return bad("source must be 'web'");
  if (status !== 'submitted') return bad("status must be 'submitted'");
  if (typeof email !== 'string' || email.length > 320 || !EMAIL_RE.test(email.trim())) return bad('email must be an e-mail address');
  if (typeof name !== 'string' || !name.trim() || name.length > 200) return bad('name is required (at most 200 characters)');
  if (!isPlainObject(data)) return bad('data must be an object');
  if (profileClaim !== undefined && (typeof profileClaim !== 'string' || !PROFILE_CLAIM_RE.test(profileClaim))) {
    return bad('profileClaim must be 16–43 characters of A-Z a-z 0-9 _ -');
  }
  const envelope: Envelope = { id, submittedAt, source, status, email: email.trim(), name: name.trim(), data };
  if (profileClaim !== undefined) envelope.profileClaim = profileClaim;
  return { ok: true, envelope };
}

const FORM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * Validate a web application to one of a holon's forms (@holons/core/forms):
 * answers are checked against the definition (unknown keys dropped, choices
 * must be offered, required questions answered) and the record says which
 * form and revision it answers.
 */
export function parseFormApplication(input: unknown, def: FormDefinition, formId: string): ParseResult {
  if (!FORM_ID_RE.test(formId)) return bad('form must be 1–64 characters of a-z 0-9 _ -');
  const parsed = parseEnvelope(input);
  if (!parsed.ok) return parsed;
  const { data, errors } = parseAnswers(def, parsed.envelope.data);
  if (errors.length) return bad(errors.map((e) => `data.${e.key} ${e.error}`).join('; '));
  const missing = missingFields(def, data);
  if (missing.length) return bad(`missing or invalid: ${missing.map((k) => `data.${k}`).join(', ')}`);
  const record: WebApplication = { ...parsed.envelope, data, form: formId };
  if (typeof def.revision === 'number') record.revision = def.revision;
  return { ok: true, record };
}

/** The lens could not be made private (or no key is held for it): nothing was written. */
export class ApplicationsNotSealedError extends Error {
  constructor(holon: string, reason?: string) {
    super(`applications of ${holon} are not sealed${reason ? `: ${reason}` : ''} — refusing to write in the clear`);
    this.name = 'ApplicationsNotSealedError';
  }
}

const inFlight = new WeakMap<object, Map<string, Promise<void>>>();

/**
 * Make sure the holon's `applications` lens is private and this identity
 * holds its key: lock it (audience: the holon itself) when it is public.
 * Idempotent; concurrent calls share one lock.
 */
export function ensureApplicationsSealed(hs: HoloSphere, holon: string): Promise<void> {
  let byHolon = inFlight.get(hs);
  if (!byHolon) inFlight.set(hs, (byHolon = new Map()));
  const running = byHolon.get(holon);
  if (running) return running;
  const scope: Scope = { holon, lens: APPLICATIONS_LENS };
  const p = (async () => {
    try {
      if (!(await isLocked(hs, scope))) await lock(hs, scope);
    } catch (err) {
      throw new ApplicationsNotSealedError(holon, (err as Error)?.message);
    }
    if (!(await isLocked(hs, scope))) throw new ApplicationsNotSealedError(holon, 'the lens is still public after locking');
    if (!hs.privacy?.holdsKey(scope)) throw new ApplicationsNotSealedError(holon, 'the lens is private but this identity holds no key for it');
  })().finally(() => byHolon.delete(holon));
  byHolon.set(holon, p);
  return p;
}

/**
 * Keep an application in the holon's sealed `applications` lens, under its
 * own id. A repeated id leaves the stored record as it is (a steward may have
 * moved it on) and answers `{ created: false }`.
 */
export async function storeApplication(
  hs: HoloSphere,
  holon: string,
  record: { id: string } & Record<string, unknown>,
): Promise<{ created: boolean }> {
  await ensureApplicationsSealed(hs, holon);
  const existing = await hs.get(holon, APPLICATIONS_LENS, record.id);
  if (existing) return { created: false };
  await hs.put(holon, APPLICATIONS_LENS, record);
  return { created: true };
}

/** The claim token in a `/start profile_<token>` payload, or null. */
export function parseProfileClaimPayload(payload: string | null | undefined): string | null {
  const raw = String(payload ?? '').trim();
  if (!raw.startsWith(PROFILE_CLAIM_PREFIX)) return null;
  const token = raw.slice(PROFILE_CLAIM_PREFIX.length);
  return PROFILE_CLAIM_RE.test(token) ? token : null;
}

/** The profile fields an application's answers hold (only those answered). */
export function profileFromApplication(data: ApplicationData | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of PROFILE_KEYS) {
    const v = data?.[key];
    if (typeof v === 'string' && v.trim()) out[key] = v.trim();
  }
  return out;
}

/**
 * The application whose profile claim is `token`, with its profile fields,
 * or null for an unknown or spent token.
 */
export async function findProfileClaim(
  hs: HoloSphere,
  holon: string,
  token: string,
): Promise<{ application: WebApplication & Record<string, unknown>; profile: Record<string, string> } | null> {
  if (!PROFILE_CLAIM_RE.test(token)) return null;
  await ensureApplicationsSealed(hs, holon);
  const all = ((await hs.getAll(holon, APPLICATIONS_LENS)) ?? []) as Array<WebApplication & Record<string, unknown>>;
  const application = all.find((a) => a && typeof a.profileClaim === 'string' && a.profileClaim === token);
  return application ? { application, profile: profileFromApplication(application.data) } : null;
}

/**
 * Spend a claim once its profile is written: drop the token so the link
 * works once, and note who redeemed it. The application stays sealed.
 */
export async function spendProfileClaim(
  hs: HoloSphere,
  holon: string,
  application: WebApplication & Record<string, unknown>,
  claimedBy: string | number,
): Promise<void> {
  await ensureApplicationsSealed(hs, holon);
  const { profileClaim: _spent, ...rest } = application;
  await hs.put(holon, APPLICATIONS_LENS, { ...rest, profileClaimedBy: String(claimedBy), profileClaimedAt: new Date().toISOString() });
}
