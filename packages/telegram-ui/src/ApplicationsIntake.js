// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

/**
 * @fileoverview Applications from the web, kept sealed in a holon.
 *
 * Every holon can have forms (an application, a pilot sign-up, an intake),
 * and every one is handled the same way:
 *
 *   GET  /forms/:holon/:form          the definition, for any site or app to render
 *   POST /applications/:holon/:form   an application to it
 *   POST /applications                the same, for APPLICATIONS_HOLON's `apply`
 *                                     (the address liminalvillage.com/apply uses)
 *
 * A form is data (@holons/core/forms): the holon's own `forms/<form>` item,
 * else data/forms/<holon>/<form>.json shipped with the bot. Answers are checked
 * against it and kept in the holon's `applications` lens, sealed
 * (@holons/core/applications), and the form's own
 * `metadata.adminNotification.channel` hears about each new one. Websites
 * never write to Nostr themselves. This module only wires HTTP.
 *
 *   APPLICATIONS_TOKEN  shared secret; unset → every POST is refused
 *   APPLICATIONS_HOLON  the holon `POST /applications` means (default: Liminal Village)
 *
 * @module src/ApplicationsIntake
 */

import { createHash, timingSafeEqual } from 'crypto';
import { readFileSync } from 'fs';
import {
  APPLICATIONS_LENS,
  ApplicationsNotSealedError,
  DEFAULT_APPLICATIONS_HOLON,
  MAX_APPLICATION_BYTES,
  parseFormApplication,
  storeApplication,
} from '@holons/core/applications';
import { describeAnswers, validateDefinition } from '@holons/core/forms';

export const FORMS_LENS = 'forms';
const FORM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const HOLON_RE = /^-?[A-Za-z0-9_.:]{1,128}$/;

const digest = s => createHash('sha256').update(String(s)).digest();

/** Constant-time: does the request carry `Authorization: Bearer <token>`? */
export function bearerMatches(header, token) {
  if (!token) return false;
  const m = /^Bearer\s+(.+)$/i.exec(String(header ?? '').trim());
  if (!m) return false;
  return timingSafeEqual(digest(m[1].trim()), digest(token));
}

/** A form shipped with the bot (data/forms/<holon>/<form>.json), or null. */
export function builtinForm(holon, formId) {
  if (!HOLON_RE.test(String(holon)) || !FORM_ID_RE.test(String(formId))) {
    return null;
  }
  try {
    return JSON.parse(
      readFileSync(
        new URL(`../data/forms/${holon}/${formId}.json`, import.meta.url),
        'utf8'
      )
    );
  } catch {
    return null;
  }
}

/**
 * A holon's form: its own `forms` item first (when the definition is valid),
 * else the one shipped with the bot. Null when there is neither.
 */
export async function loadForm(
  db,
  holon,
  formId,
  { builtin = builtinForm, log = console } = {}
) {
  try {
    const published = await db?.get?.(holon, FORMS_LENS, formId);
    if (published) {
      const problems = validateDefinition(published);
      if (!problems.length) return published;
      log.warn?.(
        `[applications] ${holon}/${FORMS_LENS}/${formId} is not a valid form: ${problems.join('; ')}`
      );
    }
  } catch (err) {
    log.warn?.(
      `[applications] reading ${holon}/${FORMS_LENS}/${formId} failed: ${err?.message || err}`
    );
  }
  return builtin(holon, formId);
}

/** The Telegram chat a form reports new applications to, if any. */
export function channelFor(def) {
  const n = def?.metadata?.adminNotification;
  if (!n || n.enabled === false || n.notifyOnSubmit === false) return null;
  return String(n.channel ?? '').trim() || null;
}

/** The message a channel gets: which form, then the answers. */
export function applicationMessage(def, record) {
  const title = def?.metadata?.title || record.form;
  return `📝 New application: ${title}\n\n${describeAnswers(def, record.data)}`.slice(
    0,
    4000
  );
}

/** The holon and form a request names; `/applications` alone means APPLICATIONS_HOLON's `apply`. */
function routeOf(req, env) {
  const holon = String(
    req.params?.holon ?? env.APPLICATIONS_HOLON ?? DEFAULT_APPLICATIONS_HOLON
  ).trim();
  const form = String(req.params?.form ?? 'apply');
  return HOLON_RE.test(holon) && FORM_ID_RE.test(form) ? { holon, form } : null;
}

/**
 * POST /applications[/:holon/:form]. `notify(chatId, text)` sends the
 * channel message (the bot's own Telegram client).
 * @param {{ getDb: () => any, env?: Record<string, string|undefined>, log?: Console,
 *   notify?: (chatId: string, text: string) => Promise<unknown>,
 *   builtin?: (holon: string, form: string) => any }} deps
 */
export function applicationsHandler({
  getDb,
  env = process.env,
  log = console,
  notify,
  builtin,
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
    const route = routeOf(req, env);
    if (!route) return res.status(404).json({ error: 'no such form' });

    const db = getDb();
    if (!db) return res.status(503).json({ error: 'no database' });
    const def = await loadForm(db, route.holon, route.form, { builtin, log });
    if (!def) return res.status(404).json({ error: 'no such form' });

    const parsed = parseFormApplication(req.body, def, route.form);
    if (!parsed.ok) {
      return res.status(parsed.status).json({ error: parsed.error });
    }

    try {
      const { created } = await storeApplication(
        db,
        route.holon,
        parsed.record
      );
      log.info?.(
        `[applications] ${created ? 'stored' : 'already had'} ${parsed.record.id} (${route.form}) in ${route.holon}/${APPLICATIONS_LENS} (sealed)`
      );
      const channel = created && notify ? channelFor(def) : null;
      if (channel) {
        notify(channel, applicationMessage(def, parsed.record)).catch(err =>
          log.warn?.(
            `[applications] telling ${channel} failed: ${err?.message || err}`
          )
        );
      }
      return res.json({
        ok: true,
        holon: route.holon,
        lens: APPLICATIONS_LENS,
        form: route.form,
        id: parsed.record.id,
        notified: Boolean(channel),
      });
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
  };
}

/** GET /forms/:holon/:form — the definition, without who gets notified. */
export function formDefinitionHandler({
  getDb,
  env = process.env,
  log = console,
  builtin,
}) {
  return async (req, res) => {
    const route = routeOf(req, env);
    if (!route) return res.status(404).json({ error: 'no such form' });
    const def = await loadForm(getDb(), route.holon, route.form, {
      builtin,
      log,
    });
    if (!def) return res.status(404).json({ error: 'no such form' });
    const { metadata = {}, ...rest } = def;
    const { adminNotification: _private, ...publicMetadata } = metadata;
    return res.json({ ...rest, id: route.form, metadata: publicMetadata });
  };
}

/** Mount the applications and forms routes on an Express app. */
export function mountApplications(app, deps) {
  const post = applicationsHandler(deps);
  app.post('/applications', post);
  app.post('/applications/:holon/:form', post);
  app.get('/forms/:holon/:form', formDefinitionHandler(deps));
}
