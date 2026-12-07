// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

/**
 * @fileoverview A holon's forms over HTTP, and the applications sent to them.
 *
 *   GET  /forms/:holon/:form          the form's definition (public; who is
 *                                     notified is left out)
 *   POST /applications/:holon/:form   one application, `Authorization:
 *                                     Bearer <APPLICATIONS_TOKEN>`; checked
 *                                     against the form, kept SEALED in the
 *                                     holon's `applications` lens, and the
 *                                     form's Telegram chats are told
 *
 * A form is the holon's `forms/<form>` record, else the file
 * `data/forms/<holon>/<form>.json` shipped with the bot (FORMS_DIR overrides
 * the folder). The rules live in @holons/core/forms and
 * @holons/core/applications; this module only wires HTTP and Telegram.
 *
 *   APPLICATIONS_TOKEN  shared secret; unset → every POST is refused
 *
 * @module src/ApplicationsIntake
 */

import { createHash, timingSafeEqual } from 'crypto';
import { readFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  APPLICATIONS_LENS,
  ApplicationsNotSealedError,
  MAX_APPLICATION_BYTES,
  applicationSummary,
  parseApplication,
  storeApplication,
} from '@holons/core/applications';
import {
  isFormId,
  notifyTargets,
  parseFormDefinition,
  publicForm,
  readForm,
} from '@holons/core/forms';

const HOLON_RE = /^-?[A-Za-z0-9_]{1,64}$/;
const DEFAULT_FORMS_DIR = fileURLToPath(
  new URL('../data/forms/', import.meta.url)
);

const digest = s => createHash('sha256').update(String(s)).digest();

/** Constant-time: does the request carry `Authorization: Bearer <token>`? */
export function bearerMatches(header, token) {
  if (!token) return false;
  const m = /^Bearer\s+(.+)$/i.exec(String(header ?? '').trim());
  if (!m) return false;
  return timingSafeEqual(digest(m[1].trim()), digest(token));
}

/**
 * The holon's form: its `forms` record first, else the bot's file. Null
 * when the ids are not valid or neither exists.
 */
export async function loadForm(db, holon, formId, { formsDir } = {}) {
  if (!HOLON_RE.test(String(holon)) || !isFormId(formId)) return null;
  if (db) {
    const stored = await readForm(db, holon, formId);
    if (stored) return stored;
  }
  const dir = formsDir || process.env.FORMS_DIR || DEFAULT_FORMS_DIR;
  try {
    const raw = await readFile(path.join(dir, holon, `${formId}.json`), 'utf8');
    const parsed = parseFormDefinition(JSON.parse(raw));
    return parsed.ok ? parsed.form : null;
  } catch {
    return null;
  }
}

/** GET /forms/:holon/:form */
export function formHandler({ getDb, formsDir }) {
  return async (req, res) => {
    const form = await loadForm(getDb(), req.params.holon, req.params.form, {
      formsDir,
    });
    if (!form) return res.status(404).json({ error: 'no such form' });
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.json(publicForm(form));
  };
}

/** POST /applications/:holon/:form */
export function applicationsHandler({
  getDb,
  telegram,
  formsDir,
  env = process.env,
  log = console,
}) {
  return async (req, res) => {
    const token = env.APPLICATIONS_TOKEN;
    if (!token) {
      log.warn('[applications] APPLICATIONS_TOKEN is not set — refusing');
      return res.status(503).json({ error: 'applications intake is disabled' });
    }
    if (!bearerMatches(req.headers?.authorization, token)) {
      return res.status(401).json({ error: 'unauthorized' });
    }
    if (Number(req.headers?.['content-length'] ?? 0) > MAX_APPLICATION_BYTES) {
      return res.status(413).json({ error: 'application too large' });
    }

    const db = getDb();
    if (!db) return res.status(503).json({ error: 'no database' });
    const holon = String(req.params.holon);
    const form = await loadForm(db, holon, req.params.form, { formsDir });
    if (!form) return res.status(404).json({ error: 'no such form' });

    const parsed = parseApplication(form, req.body);
    if (!parsed.ok) {
      return res
        .status(parsed.status)
        .json({ error: parsed.error, errors: parsed.errors });
    }
    const record = parsed.record;

    let created;
    try {
      ({ created } = await storeApplication(db, holon, record));
    } catch (err) {
      if (err instanceof ApplicationsNotSealedError) {
        log.error(`[applications] ${err.message}`);
        return res
          .status(503)
          .json({ error: 'applications are not sealed yet' });
      }
      log.error('[applications] store failed:', err);
      return res.status(500).json({ error: 'could not store the application' });
    }
    log.info?.(
      `[applications] ${created ? 'stored' : 'already had'} ${record.id} (${form.id}) in ${holon}/${APPLICATIONS_LENS}, sealed`
    );

    // Tell the team once: a repeated id was already announced.
    let notified = 0;
    if (created && telegram) {
      const text = applicationSummary(form, record).slice(0, 4000);
      for (const chat of notifyTargets(form)) {
        try {
          await telegram.sendMessage(chat, text, {
            disable_web_page_preview: true,
          });
          notified++;
        } catch (err) {
          log.warn(
            `[applications] could not tell ${chat} about ${record.id}: ${err?.message || err}`
          );
        }
      }
    }

    return res.json({
      ok: true,
      holon,
      form: form.id,
      lens: APPLICATIONS_LENS,
      id: record.id,
      created,
      notified,
    });
  };
}

/** Mount the routes on an Express app. */
export function mountApplications(app, deps) {
  app.get('/forms/:holon/:form', formHandler(deps));
  app.post('/applications/:holon/:form', applicationsHandler(deps));
}
