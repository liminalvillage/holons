// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/applications — submissions to a holon's forms.
 *
 * A website hands each submission to the bot (it never writes to relays
 * itself); the bot checks it against the holon's form
 * (`@holons/core/forms`) and keeps it here. An application holds an e-mail
 * address and personal answers, so the holon keeps it in its `applications`
 * lens SEALED: the lens is locked (see `@holons/core/privacy`) with the holon
 * itself as its audience, so its members read it and nobody else does.
 * `storeApplication` never writes in the clear: if the lens is not private
 * with a key this identity holds, it throws `ApplicationsNotSealedError`
 * before anything reaches the wire.
 */

import type { HoloSphere } from 'holosphere';
import { checkAnswers, describeAnswers, type AnswerError, type FormAnswers, type FormDefinition } from '../forms/index.js';
import { isLocked, lock } from '../privacy/audience.js';
import type { Scope } from '../privacy/types.js';

export const APPLICATIONS_LENS = 'applications';
/** The largest application accepted, serialized (relays cap events near 64 KB). */
export const MAX_APPLICATION_BYTES = 48 * 1024;

/** An application as the holon keeps it. */
export interface Application {
  id: string;
  /** The form it answers. */
  form: string;
  /** The form's revision it was checked against, when the form has one. */
  revision?: number;
  submittedAt: string;
  receivedAt: string;
  source: 'web';
  status: 'submitted';
  email: string;
  name: string;
  data: FormAnswers;
}

export type ParseResult =
  | { ok: true; record: Application }
  | { ok: false; status: 400 | 413; error: string; errors?: AnswerError[] };

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (error: string, errors?: AnswerError[]): ParseResult => ({ ok: false, status: 400, error, ...(errors ? { errors } : {}) });

/**
 * Check a submission as it arrives over HTTP:
 * `{ id, submittedAt, source: 'web', status: 'submitted', email, name, data }`,
 * with `data` checked against `form`. Unknown keys are dropped.
 */
export function parseApplication(form: FormDefinition, input: unknown, opts: { now?: () => Date } = {}): ParseResult {
  if (!isObject(input)) return bad('the body must be a JSON object');
  let size: number;
  try {
    size = new TextEncoder().encode(JSON.stringify(input)).length;
  } catch {
    return bad('the body is not serializable');
  }
  if (size > MAX_APPLICATION_BYTES) return { ok: false, status: 413, error: `an application is at most ${MAX_APPLICATION_BYTES} bytes` };

  const { id, submittedAt, source, status, email, name, data } = input;
  if (typeof id !== 'string' || !ID_RE.test(id)) return bad('id must be 1–128 characters of A-Z a-z 0-9 . _ : -');
  if (typeof submittedAt !== 'string' || Number.isNaN(Date.parse(submittedAt))) return bad('submittedAt must be an ISO date');
  if (source !== 'web') return bad("source must be 'web'");
  if (status !== 'submitted') return bad("status must be 'submitted'");
  if (typeof email !== 'string' || email.length > 320 || !EMAIL_RE.test(email.trim())) return bad('email must be an e-mail address');
  if (typeof name !== 'string' || !name.trim() || name.length > 200) return bad('name is required (at most 200 characters)');

  const checked = checkAnswers(form, data);
  if (!checked.ok) return bad(checked.errors.map((e) => e.message).join('; '), checked.errors);

  const record: Application = {
    id,
    form: form.id,
    submittedAt,
    receivedAt: (opts.now?.() ?? new Date()).toISOString(),
    source,
    status,
    email: email.trim(),
    name: name.trim(),
    data: checked.data,
  };
  if (typeof form.revision === 'number') record.revision = form.revision;
  return { ok: true, record };
}

/** The lens could not be made private (or no key is held for it): nothing was written. */
export class ApplicationsNotSealedError extends Error {
  readonly holon: string;
  constructor(holon: string, reason?: string) {
    super(`applications of ${holon} are not sealed${reason ? `: ${reason}` : ''} — refusing to write in the clear`);
    this.name = 'ApplicationsNotSealedError';
    this.holon = holon;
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
  })().finally(() => byHolon!.delete(holon));
  byHolon.set(holon, p);
  return p;
}

/**
 * Keep an application in the holon's sealed `applications` lens, under its
 * own id. A repeated id leaves the stored record as it is (a steward may
 * have moved it on) and answers `{ created: false }`.
 */
export async function storeApplication(hs: HoloSphere, holon: string, record: Application): Promise<{ created: boolean }> {
  await ensureApplicationsSealed(hs, holon);
  const existing = (await hs.get(holon, APPLICATIONS_LENS, record.id)) as { _deleted?: boolean } | null;
  if (existing && !existing._deleted) return { created: false };
  await hs.put(holon, APPLICATIONS_LENS, { ...record });
  return { created: true };
}

/** The team's notice of a new application: who, then the answers section by section. */
export function applicationSummary(form: FormDefinition, record: Application): string {
  const title = form.metadata?.title ?? form.id;
  // The form usually asks name and e-mail itself; say who only when it does not.
  const asks = new Set(form.sections.map((q) => q.id));
  const from = asks.has('name') && asks.has('email') ? '' : `\nFrom: ${record.name} <${record.email}>`;
  const head = `📝 New application: ${title}${from}`;
  const body = describeAnswers(form, record.data);
  return body ? `${head}\n\n${body}` : head;
}
