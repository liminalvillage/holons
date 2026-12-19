// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What holons-site is asked to do, checked before it listens on anything:
// every mistake is one line that names the option, not a stack after start.

import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { secretHexOf } from '@holons/core/auth';

export const SITE_USAGE = `holons-site --holon <id> [options]

  --holon <id>        The public holon the site shows.
  --app <namespace>   Where its records are kept (default: HOLONS_APP from the
                      environment, else the live Holons).
  --port <n>          Public port (default 4300).
  --host <address>    Public address to listen on (default 127.0.0.1).
  --relays <url,url>  Relays to use (default: HOLOSPHERE_RELAYS from the environment,
                      else the public community relays).
  --page <file>       Your own HTML for / (put <holon-site> elements in it), in place
                      of the built-in page. Read again on every visit.
  --ttl <seconds>     How long one read serves everyone (default 20).

  The agent (optional):
  --key-file <file>   The site agent's nsec (or HOLONS_SITE_KEY). Its key must be
                      linked to the holon, and named in settings.site.agent.
  --desk-port <n>     The desk's port, always on 127.0.0.1 (default 8791).
  --state <file>      Where conversations are kept (default under ~/.holons-site).
`;

export interface SiteOptions {
  help?: true;
  holon: string;
  appName?: string;
  port: number;
  host: string;
  relays?: string[];
  page?: string;
  ttlMs: number;
  keyFile?: string;
  deskPort: number;
  state?: string;
}

function portOf(v: string, what: string): number | string {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : `${what} must be a whole number from 1 to 65535, not ${JSON.stringify(v)}`;
}

/** The options, or what is wrong with them in one line. */
export function parseSiteOptions(argv: string[], env: Record<string, string | undefined>): SiteOptions | string {
  let values: Record<string, string | boolean | undefined>;
  try {
    values = parseArgs({
      args: argv,
      options: {
        holon: { type: 'string' },
        app: { type: 'string' },
        port: { type: 'string', default: '4300' },
        host: { type: 'string', default: '127.0.0.1' },
        relays: { type: 'string' },
        page: { type: 'string' },
        ttl: { type: 'string', default: '20' },
        'key-file': { type: 'string' },
        'desk-port': { type: 'string', default: '8791' },
        state: { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    }).values;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  if (values.help) return { help: true, holon: '', port: 0, host: '', ttlMs: 0, deskPort: 0 };
  const holon = String(values.holon ?? '').trim();
  if (!holon) return '--holon is required';
  const port = portOf(String(values.port), '--port');
  if (typeof port === 'string') return port;
  const deskPort = portOf(String(values['desk-port']), '--desk-port');
  if (typeof deskPort === 'string') return deskPort;
  const ttl = Number(values.ttl);
  if (!Number.isFinite(ttl) || ttl <= 0) return `--ttl must be a number of seconds above 0, not ${JSON.stringify(values.ttl)}`;
  const appName = (typeof values.app === 'string' ? values.app : env.HOLONS_APP)?.trim() || undefined;
  const relays = typeof values.relays === 'string' ? values.relays.split(',').map((r) => r.trim()).filter(Boolean) : undefined;
  if (relays && !relays.length) return '--relays names no relay';
  return {
    holon,
    ...(appName ? { appName } : {}),
    port,
    host: String(values.host),
    ...(relays ? { relays } : {}),
    ...(typeof values.page === 'string' ? { page: values.page } : {}),
    ttlMs: ttl * 1000,
    ...(typeof values['key-file'] === 'string' ? { keyFile: values['key-file'] } : {}),
    deskPort,
    ...(typeof values.state === 'string' ? { state: values.state } : {}),
  };
}

/** The agent's secret key (hex): from the key file, else HOLONS_SITE_KEY; null when none is given; a line saying what is wrong. */
export async function readAgentKey(keyFile: string | undefined, env: Record<string, string | undefined>): Promise<{ secret: string | null } | { error: string }> {
  let raw: string | undefined;
  if (keyFile) {
    try {
      raw = await readFile(keyFile, 'utf8');
    } catch {
      return { error: `key file ${keyFile}: not found` };
    }
  } else raw = env.HOLONS_SITE_KEY;
  if (raw === undefined || raw.trim() === '') return keyFile ? { error: `key file ${keyFile}: empty` } : { secret: null };
  const secret = secretHexOf(raw);
  return secret ? { secret } : { error: `${keyFile ? `key file ${keyFile}` : 'HOLONS_SITE_KEY'}: not an nsec or hex key` };
}
