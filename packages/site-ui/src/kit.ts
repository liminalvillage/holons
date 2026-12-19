// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The kit: what someone's Claude runs to put their site at a meeting place
// and keep it up to date. A meeting place serves it as ONE file (built by
// build-kit.mjs), so it needs Node and nothing else. Every command does one
// thing, says what happened in plain lines, and leaves.
//
//   holon.json, in the site's folder: which holon, which meeting place. Public.
//   ~/.holons-site/<holon>/: the key and the conversations. Never in the
//   site's folder, which people upload whole.
//
// Core decides everything; this file only reads words and writes lines. What
// other sites wrote is printed on one line and in quotes: it is for reading,
// never a line of the kit's own.

import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { pubkeyOfSecret, secretHexOf } from '@holons/core/auth';
import { GENE_LIMITS, putGene } from '@holons/core/dna';
import { caughtUp, createHoloSphere, type HoloSphere } from '@holons/core/holosphere';
import { createNeed } from '@holons/core/needs';
import { directMessageFilter, type NostrEventLike } from '@holons/core/nostr';
import { createOffer } from '@holons/core/offers';
import { foundHolon, newHolonIdFor } from '@holons/core/protocol';
import { patchSettings, readHolonSettings } from '@holons/core/settings';
import { CHAT_LINK_RULE, SITE_CATEGORIES, SITE_UNITS, chatLink, nearestWord, saveSiteSettings, siteCategory, siteUnit, upNext, type HolonSite, type SiteIdentity } from '@holons/core/site';
import { createTask, QUEST_FREQUENCIES, type Quest } from '@holons/core/tasks';
import { holosphereBridgePorts, holosphereNegotiatorPorts } from '@holons/notes-ui/holosphere';
import { createNegotiator, type MoveInput, type Negotiator, type ThreadView } from '@holons/notes-ui/negotiate';
import { freshState, loadState, saveState } from '@holons/notes-ui/state';

/** What a meeting place says about itself at `/meeting.json`. */
export interface MeetingInfo {
  meeting: string;
  title: string;
  app: string;
  relays: string[];
  /** The meeting place's own group chat, if its host gave one. */
  chat?: string;
}

/** One line of `/sites.json`. */
export interface MeetingSite extends SiteIdentity {
  about: string;
  programme: number;
  needs: number;
  yields: number;
}

export interface KitEnv {
  cwd: string;
  home: string;
  say(line: string): void;
  fetch: typeof fetch;
}

const USAGE = `kit.mjs <command>

  start --at <meeting place> --name <name> --about <one or two sentences> [--color #rrggbb]
  who                                  who else is here
  look [site]                          what a site says (yours when none is named), with ids
  add event --title <t> --when <2027-01-20 or 2027-01-20T18:30> [--ends <same>] [--repeat weekly] [--place <p>] [--text <t>]
  add offer --title <t> --category <c> --quantity <n> --unit <u> [--mode give|lend|sell] [--price <n> --currency EUR] [--text <t>]
  add need  --title <t> --category <c> --quantity <n> --unit <u> [--urgent] [--text <t>]
  change <id> [the same options]
  remove <id>
  about [--name <name>] [--about <text>] [--color #rrggbb] [--url <your website>] [--chat <invite link, or "">]
  talks                                your conversations with other sites
  ask <site> <id> [--quantity <n>] [--when <w>] [--where <w>] [--from <your offer id>] [--text <words>]
  answer <talk> inquire --text <words> write back
  answer <talk> propose [--quantity <n>] [--when <w>] [--where <w>] [--text <words>]
  answer <talk> agree|decline [--text <words>]
  leave                                stop showing at the meeting place
  join                                 show it there again
`;

/** Something the person (or their Claude) can put right. */
export class KitError extends Error {}

const line = (s: unknown): string => String(s ?? '').replace(/\s+/g, ' ').trim();
const said = (s: unknown): string => JSON.stringify(line(s));
const num = (v: unknown, what: string): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new KitError(`--${what} must be a number above 0.`);
  return n;
};
const amount = (x: { quantity: number; unit: string }): string => (x.unit === 'one' ? `${x.quantity}` : `${x.quantity} ${x.unit}`);

/** A web address as people type it: `forno-sereno.it` is https, a machine on this network is http. */
export function address(v: string): string {
  const s = v.trim().replace(/\/+$/, '');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  const host = s.split(/[/:]/)[0].toLowerCase();
  const near = host === 'localhost' || host.endsWith('.local') || /^(127|10)\.\d+\.\d+\.\d+$/.test(host) || /^192\.168\.\d+\.\d+$/.test(host);
  return `${near ? 'http' : 'https'}://${s}`;
}

const WHEN = /^\d{4}-\d\d-\d\d(T\d\d:\d\d)?$/;
function when(v: string | undefined, what: string): string | undefined {
  if (v === undefined) return undefined;
  const s = v.trim().replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d)$/, '$1T$2');
  if (!WHEN.test(s) || Number.isNaN(Date.parse(s))) throw new KitError(`--${what} must look like 2027-01-20 or 2027-01-20T18:30.`);
  return s;
}

interface Here {
  /** The meeting place's address. */
  at: string;
  holon: string;
}

interface Session extends Here {
  hs: HoloSphere;
  secret: string;
  dir: string;
  info: MeetingInfo;
}

const OPTIONS = {
  at: { type: 'string' }, name: { type: 'string' }, about: { type: 'string' }, color: { type: 'string' }, url: { type: 'string' },
  title: { type: 'string' }, when: { type: 'string' }, ends: { type: 'string' }, repeat: { type: 'string' }, place: { type: 'string' }, text: { type: 'string' },
  category: { type: 'string' }, quantity: { type: 'string' }, unit: { type: 'string' }, mode: { type: 'string' }, price: { type: 'string' },
  currency: { type: 'string' }, urgent: { type: 'boolean' }, chat: { type: 'string' }, where: { type: 'string' }, from: { type: 'string' }, help: { type: 'boolean', short: 'h' },
} as const;
type Values = { [K in keyof typeof OPTIONS]?: (typeof OPTIONS)[K]['type'] extends 'boolean' ? boolean : string };

async function getJson<T>(env: KitEnv, at: string, path: string, notFound?: string): Promise<T> {
  let res: Response;
  try {
    res = await env.fetch(`${at}${path}`, { signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new KitError(`The meeting place at ${at} does not answer. Check the address and the connection.`);
  }
  if (!res.ok) throw new KitError(res.status === 404 ? (notFound ?? `${at}${path} is not there. A site that just joined can take some seconds to show.`) : `The meeting place answered ${res.status} for ${path}. Try again in a moment.`);
  try {
    return (await res.json()) as T;
  } catch {
    throw new KitError(notFound ?? `${at}${path} is not what a meeting place answers. Check the address.`);
  }
}

async function hereIn(dir: string): Promise<Here | null> {
  try {
    const h = JSON.parse(await readFile(join(dir, 'holon.json'), 'utf8')) as Here;
    return typeof h.holon === 'string' && typeof h.at === 'string' ? h : null;
  } catch {
    return null;
  }
}

/** This folder's site, or the one of the folder it is in (a website is often a folder inside someone's notes). */
async function hereOrAbove(env: KitEnv): Promise<Here | null> {
  for (let dir = env.cwd; dir !== env.home; dir = dirname(dir)) {
    const h = await hereIn(dir);
    if (h) return h;
    if (dirname(dir) === dir) break;
  }
  return null;
}

/** The site these commands are about: here, above, or the only one in a folder right below. */
async function here(env: KitEnv): Promise<Here> {
  const above = await hereOrAbove(env);
  if (above) return above;
  const folders = (await readdir(env.cwd, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory());
  const below = (await Promise.all(folders.map((d) => hereIn(join(env.cwd, d.name))))).filter((h) => h !== null);
  if (below.length === 1) return below[0];
  throw new KitError(`There is no holon.json in ${env.cwd}. Run this in your site's folder, or run start first.`);
}

const dirOf = (env: KitEnv, holon: string): string => join(env.home, '.holons-site', holon.replace(/[^\w-]/g, '_'));

const openAs = (info: MeetingInfo, secret: string): Promise<HoloSphere> =>
  Promise.resolve(createHoloSphere({ appName: info.app, relays: info.relays, privateKey: secret, store: { adapter: 'memory' }, awaitReady: true }));

/** Shut the instance once the relays took everything; says so when they did not. */
async function finish(hs: HoloSphere): Promise<void> {
  const transport = (hs as unknown as { _relayTransport?: { drain(ms: number): Promise<number> } })._relayTransport;
  const left = (await transport?.drain(10_000)) ?? 0;
  await (hs as unknown as { close(o: { drainMs: number }): Promise<void> }).close({ drainMs: 0 });
  if (left) throw new KitError('The relays did not take everything that was written. Check the connection and run the command again.');
}

/** Run `fn` signed in as this folder's site. */
async function signedIn(env: KitEnv, fn: (s: Session) => Promise<void>): Promise<void> {
  const h = await here(env);
  const dir = dirOf(env, h.holon);
  const raw = await readFile(join(dir, 'key'), 'utf8').catch(() => null);
  if (raw === null) {
    throw new KitError(
      `The key of this site is not on this computer (looked in ${dir}). Copy that folder over from the computer that ran start. ` +
        'Or, to begin a new site here: delete holon.json and run start again (the old one stays listed until it leaves, from the computer that has its key).',
    );
  }
  const secret = secretHexOf(raw);
  if (!secret) throw new KitError(`The key file ${join(dir, 'key')} is damaged: it holds no key. If you have a copy of that folder, put it back.`);
  const info = await getJson<MeetingInfo>(env, h.at, '/meeting.json');
  const hs = await openAs(info, secret);
  try {
    if (!(await readHolonSettings(hs, h.holon)) || !caughtUp(hs, h.holon, 'settings')) throw new KitError('The relays do not answer right now. Try again in a moment.');
    await fn({ ...h, hs, secret, dir, info });
  } catch (err) {
    await finish(hs).catch(() => undefined);
    throw err;
  }
  await finish(hs);
}

// ── Joining ────────────────────────────────────────────────────────────────

async function start(env: KitEnv, v: Values): Promise<void> {
  const existing = await hereOrAbove(env);
  if (existing) throw new KitError(`This folder already has a site, ${existing.holon}. Use about to change what it says, or start in another folder.`);
  if (!v.at || !v.name?.trim() || !v.about?.trim()) throw new KitError('start needs --at, --name and --about.');
  // Everything is checked before anything is written: a start that fails leaves nothing behind.
  const name = line(v.name);
  if (name.length > GENE_LIMITS.title) throw new KitError(`--name is at most ${GENE_LIMITS.title} characters (yours has ${name.length}).`);
  aboutText(v.about);
  const at = address(v.at);
  const color = colorOf(v.color);
  const info = await getJson<MeetingInfo>(env, at, '/meeting.json', `${at} is not a holons meeting place. Check the address you were given.`);
  const others = await getJson<MeetingSite[]>(env, at, '/sites.json').catch(() => []);
  if (others.some((s) => s.name.trim().toLowerCase() === name.toLowerCase())) env.say(`A site called ${said(name)} is already here. If it is yours, run the kit in that site's folder instead of starting again.`);
  const secret = randomBytes(32).toString('hex');
  const hs = await openAs(info, secret);
  const holon = newHolonIdFor(hs);
  const dir = dirOf(env, holon);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(join(dir, 'key'), `${secret}\n`, { mode: 0o600 });
    await foundHolon(hs, holon, { name });
    await patchSettings(hs, holon, { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...(color ? { color } : {}) });
    await sayPurpose(hs, holon, v.about);
    await saveSiteSettings(hs, holon, { url: `${at}/s/${holon}`, agent: pubkeyOfSecret(secret), meeting: info.meeting }, await readHolonSettings(hs, holon));
    await finish(hs);
  } catch (err) {
    await finish(hs).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
  await writeFile(join(env.cwd, 'holon.json'), `${JSON.stringify({ holon, at }, null, 2)}\n`);
  env.say(`${said(name)} is now at ${info.title}.`);
  env.say(`Its id: ${holon}`);
  env.say(`Its page, until you have your own: ${at}/s/${holon}`);
  env.say(`Its key is kept in ${dir}, outside this folder, on this computer only. holon.json here is public.`);
}

/** The text of `--about`, which has to fit in the holon's purpose. */
function aboutText(v: string): string {
  const text = v.trim();
  if (text.length > GENE_LIMITS.blurb) throw new KitError(`--about is at most ${GENE_LIMITS.blurb} characters (yours has ${text.length}). Keep it to one or two sentences.`);
  return text;
}

const sayPurpose = (hs: HoloSphere, holon: string, text: string): Promise<unknown> =>
  putGene(hs, holon, { id: 'purpose', kind: 'purpose', title: 'Purpose', blurb: aboutText(text), order: 0, ack: 'read', alleles: [] } as never);

function colorOf(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  if (!/^#[0-9a-f]{6}$/i.test(v.trim())) throw new KitError('--color must look like #1d4f63.');
  return v.trim().toLowerCase();
}

async function about(env: KitEnv, v: Values): Promise<void> {
  if (!v.name && !v.about && !v.color && v.url === undefined && v.chat === undefined) throw new KitError('about needs at least one of --name, --about, --color, --url, --chat.');
  const color = colorOf(v.color);
  if (v.name && line(v.name).length > GENE_LIMITS.title) throw new KitError(`--name is at most ${GENE_LIMITS.title} characters.`);
  if (v.about) aboutText(v.about);
  const url = v.url === undefined ? undefined : address(v.url);
  if (url !== undefined && !URL.canParse(url)) throw new KitError('--url must be a web address, like https://forno-sereno.it');
  // An empty --chat takes the link away.
  const chat = v.chat === undefined ? undefined : v.chat.trim() === '' ? '' : (chatLink(v.chat) ?? '');
  if (v.chat?.trim() && !chat) throw new KitError(`${CHAT_LINK_RULE} On Telegram: the group's Invite links, or its public @name.`);
  await signedIn(env, async ({ hs, holon }) => {
    if (v.name || color) await patchSettings(hs, holon, { ...(v.name ? { name: line(v.name) } : {}), ...(color ? { color } : {}) });
    if (v.about) await sayPurpose(hs, holon, v.about);
    if (url !== undefined || chat !== undefined) await saveSiteSettings(hs, holon, { ...(url ? { url } : {}), ...(chat !== undefined ? { chat } : {}) }, await readHolonSettings(hs, holon));
  });
  env.say(chat === '' ? 'Changed: the chat link is taken away. It shows within half a minute.' : 'Changed. It shows within half a minute.');
}

async function leave(env: KitEnv): Promise<void> {
  await signedIn(env, async ({ hs, holon }) => {
    await saveSiteSettings(hs, holon, { meeting: '' }, await readHolonSettings(hs, holon));
  });
  env.say('Left. Your site no longer shows here, and sections embedded in your website stop filling in. Run join to come back.');
}

async function rejoin(env: KitEnv): Promise<void> {
  let title = '';
  await signedIn(env, async ({ hs, holon, info }) => {
    title = info.title;
    await saveSiteSettings(hs, holon, { meeting: info.meeting }, await readHolonSettings(hs, holon));
  });
  env.say(`Back at ${title}. It shows within half a minute.`);
}

// ── What the site says ─────────────────────────────────────────────────────

type Kind = 'event' | 'offer' | 'need';

/** A category or unit, as one of the shared words: anything else could never be matched. */
function shared(what: string, word: string, canonical: (w: string) => string | undefined, list: readonly string[]): string {
  const found = canonical(word);
  if (found) return found;
  const near = nearestWord(word, list);
  throw new KitError(`--${what} ${said(word)} is not one of the shared words${near ? ` (did you mean ${near}?)` : ''}. Use one of: ${list.join(', ')}.`);
}

/** The record's own fields out of the options given; only those given. */
function fieldsOf(kind: Kind, v: Values, now: Record<string, any> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (v.title !== undefined) out.title = line(v.title);
  if (v.text !== undefined) out.description = v.text.trim();
  if (kind === 'event') {
    if (v.when !== undefined) out.when = when(v.when, 'when');
    if (v.ends !== undefined) out.ends = when(v.ends, 'ends');
    if (v.place !== undefined) out.location = line(v.place);
    if (v.repeat !== undefined) {
      const often = v.repeat.trim().toLowerCase();
      if (often !== 'never' && !(QUEST_FREQUENCIES as readonly string[]).includes(often)) throw new KitError(`--repeat is one of ${QUEST_FREQUENCIES.join(', ')}, or never.`);
      out.frequency = often === 'never' ? null : often;
    }
    const from = (out.when ?? now.when) as string | undefined;
    const to = (out.ends ?? now.ends) as string | undefined;
    if (from && to && Date.parse(to) < Date.parse(from)) throw new KitError('The event ends before it starts.');
    return out;
  }
  if (v.category !== undefined) out.category = shared('category', v.category, siteCategory, SITE_CATEGORIES);
  const side = kind === 'offer' ? 'supply' : 'demand';
  const quantity = num(v.quantity, 'quantity');
  const unit = v.unit === undefined ? undefined : shared('unit', v.unit, siteUnit, SITE_UNITS);
  if (quantity !== undefined || unit !== undefined) out[side] = { ...(now[side] ?? { quantity: 1, unit: 'one' }), ...(quantity !== undefined ? { quantity } : {}), ...(unit !== undefined ? { unit } : {}) };
  if (kind === 'need' && v.urgent) out.urgency = 'urgent';
  if (kind === 'offer') {
    if (v.mode !== undefined) {
      if (!['give', 'lend', 'sell'].includes(v.mode)) throw new KitError('--mode is give, lend or sell.');
      out.mode = v.mode;
    }
    if (v.price !== undefined) out.price = num(v.price, 'price');
    if (v.currency !== undefined) out.currency = line(v.currency).toUpperCase();
  }
  return out;
}

async function add(env: KitEnv, kind: string | undefined, v: Values): Promise<void> {
  if (kind !== 'event' && kind !== 'offer' && kind !== 'need') throw new KitError('add what? event, offer or need.');
  const f = fieldsOf(kind, v) as any;
  if (!f.title) throw new KitError('--title is missing.');
  if (kind === 'event' && !f.when) throw new KitError('--when is missing.');
  if (kind !== 'event' && !f.category) throw new KitError('--category is missing: without one it can never be matched.');
  const id = `${kind}-${randomBytes(4).toString('hex')}`;
  await signedIn(env, async ({ hs, holon }) => {
    const base = { holonId: holon, initiator: { id: holon } };
    const record =
      kind === 'event'
        ? { ...createTask({ ...base, title: f.title, type: 'event' } as never), ...f }
        : kind === 'offer'
          ? createOffer({ ...base, supply: { quantity: 1, unit: 'one' }, mode: 'give', ...f, id })
          : createNeed({ ...base, ...f, id });
    await hs.put(holon, 'quests', { ...(record as object), id } as never);
  });
  const what = kind === 'event' ? '' : ` (${amount(f.supply ?? f.demand ?? { quantity: 1, unit: 'one' })}, ${f.category})`;
  env.say(`Added ${said(f.title)}${what}, id ${id}. It shows within half a minute.`);
  if (kind === 'event' && !f.frequency && Date.parse(String(f.ends ?? f.when)) < Date.now() - 86_400_000) env.say('Note: that date is past, so it will not show.');
}

/** One of this site's own live records. */
async function ownRecord(s: Session, given: string | undefined): Promise<Quest & Record<string, any>> {
  // A repeat is shown as <id>@<when>: what can be edited is its series.
  const id = given?.split('@')[0];
  if (!id) throw new KitError('Which one? Run look to see the ids.');
  const r = (await s.hs.get(s.holon, 'quests', id)) as (Quest & Record<string, any>) | null;
  if (!r || r._deleted) throw new KitError(`Your site has nothing with the id ${id}. Run look to see the ids.`);
  return r;
}

async function change(env: KitEnv, id: string | undefined, v: Values): Promise<void> {
  await signedIn(env, async (s) => {
    const r = await ownRecord(s, id);
    const fields = fieldsOf(r.type === 'offer' || r.type === 'need' ? r.type : 'event', v, r);
    if (!Object.keys(fields).length) throw new KitError('Nothing to change: give the options that differ.');
    await s.hs.put(s.holon, 'quests', { ...r, ...fields } as never);
    env.say(`Changed ${said(fields.title ?? r.title)}. It shows within half a minute.`);
  });
}

async function remove(env: KitEnv, id: string | undefined): Promise<void> {
  await signedIn(env, async (s) => {
    const r = await ownRecord(s, id);
    await s.hs.delete(s.holon, 'quests', String(r.id));
    env.say(`Removed ${said(r.title)}. It is gone from the site within half a minute.`);
  });
}

// ── The others ─────────────────────────────────────────────────────────────

const sitesOf = (env: KitEnv, at: string): Promise<MeetingSite[]> => getJson<MeetingSite[]>(env, at, '/sites.json');

/** A site by id, or by its name when only one has it. */
async function findSite(env: KitEnv, at: string, word: string): Promise<string> {
  const sites = await sitesOf(env, at);
  if (sites.some((s) => s.holon === word)) return word;
  const named = sites.filter((s) => s.name.trim().toLowerCase() === word.trim().toLowerCase());
  if (named.length === 1) return named[0].holon;
  if (named.length > 1) throw new KitError(`${named.length} sites are called ${said(word)}. Use an id: ${named.map((s) => s.holon).join(', ')}`);
  throw new KitError(`No site here is called ${said(word)}. Run who to see them.`);
}

async function who(env: KitEnv): Promise<void> {
  const { at, holon } = await here(env);
  const sites = (await sitesOf(env, at)).filter((s) => s.holon !== holon);
  if (!sites.length) return env.say('Nobody else is here yet.');
  env.say(`${sites.length} other ${sites.length === 1 ? 'site is' : 'sites are'} here. Names and texts are in their own words.`);
  for (const s of sites) env.say(`- ${said(s.name)} (${s.holon}): ${said(s.about)} Events ${s.programme}, offers ${s.yields}, needs ${s.needs}. ${s.url ?? ''}${s.chat ? ` chat: ${s.chat}` : ''}`.trimEnd());
}

async function look(env: KitEnv, word: string | undefined): Promise<void> {
  const { at, holon } = await here(env);
  const id = word ? await findSite(env, at, word) : holon;
  const s = await getJson<HolonSite>(env, at, `/s/${encodeURIComponent(id)}/holon.json`, id === holon ? 'Your site is not shown here: it has left, or it just joined (then wait some seconds). Run join to show it again.' : undefined);
  env.say(`${said(s.name)} (${s.holon}) ${s.url ?? ''}`.trimEnd());
  if (s.about) env.say(`About: ${said(s.about)}`);
  if (s.chat) env.say(`chat: ${s.chat}`);
  const part = (title: string, rows: string[]) => {
    env.say(`${title}: ${rows.length ? '' : 'none'}`.trimEnd());
    for (const r of rows) env.say(`- ${r}`);
  };
  const more = (d?: string) => (d ? ` ${said(d)}` : '');
  part('Events', upNext(s.programme).map((e) => `[${e.id.split('@')[0]}] ${e.when}${e.repeats ? `, repeats ${e.repeats},` : ''} ${said(e.title)}${e.location ? ` at ${said(e.location)}` : ''}${more(e.description)}`));
  part('Offers', s.yields.map((y) => `[${y.id}] ${said(y.title)}: ${amount(y)}, ${line(y.category ?? 'no category')}, to ${y.mode}${y.price !== undefined ? ` at ${y.price} ${line(y.currency)}`.trimEnd() : ''}${more(y.description)}`));
  part('Needs', s.needs.map((n) => `[${n.id}] ${said(n.title)}: ${amount(n)}, ${line(n.category ?? 'no category')}${n.urgent ? ', urgent' : ''}${more(n.description)}`));
  if (id !== holon) return;
  part(
    'Matches with other sites',
    s.opportunities.map((o) =>
      o.direction === 'give'
        ? `${said(o.partner.name)} needs ${said(o.need.title)}, you offer ${said(o.yield.title)} (${amount(o)}). To propose it: ask ${o.partner.holon} ${o.need.id} --quantity ${o.quantity} --from ${o.yield.id}`
        : `You need ${said(o.need.title)}, ${said(o.partner.name)} offers ${said(o.yield.title)} (${amount(o)}). To propose it: ask ${o.partner.holon} ${o.yield.id} --quantity ${o.quantity}`,
    ),
  );
}

// ── Talking ────────────────────────────────────────────────────────────────

/** NIP-59 wraps carry a time up to two days in the past. */
const LOOKBACK_SEC = 30 * 24 * 3600;

/** The conversations, caught up with the relays and settled. */
async function negotiatorOf(env: KitEnv, s: Session): Promise<Negotiator> {
  const path = join(s.dir, 'state.json');
  const state = (await loadState(path).catch(() => null)) ?? freshState();
  const ports = holosphereNegotiatorPorts(s.hs, s.holon, holosphereBridgePorts(s.hs, s.holon, { toPartners: false }));
  const negotiator = createNegotiator({ secret: s.secret, myHolon: s.holon, initiator: { id: s.holon }, state, save: (x) => saveState(path, x), ports });
  const filter = directMessageFilter(negotiator.me, Math.floor(Date.now() / 1000) - LOOKBACK_SEC);
  const wraps = (await (s.hs as unknown as { queryNostr(f: unknown): Promise<NostrEventLike[]> }).queryNostr(filter)) ?? [];
  for (const w of wraps) await negotiator.receive(w).catch(() => false);
  await negotiator.settle();
  return negotiator;
}

const termsLine = (t: Record<string, unknown> | undefined): string =>
  !t ? '' : [t.quantity !== undefined && `${t.quantity}${t.unit && t.unit !== 'one' ? ` ${t.unit}` : ''}`, t.when && `when ${said(t.when)}`, t.where && `where ${said(t.where)}`, t.price !== undefined && `price ${t.price} ${line(t.currency)}`.trim()].filter(Boolean).join(', ');

const shortTalk = (t: Pick<ThreadView, 'thread'>): string => t.thread.slice(0, 8);

function sayTalk(env: KitEnv, t: ThreadView, me: string, names: Map<string, string>): void {
  // Until they write back, what is known of them is whose record it is about.
  const theirs = t.holons[t.other] ?? (t.subject.holon === t.holons[me] ? undefined : t.subject.holon);
  const other = (theirs && names.get(theirs)) ?? theirs ?? t.other.slice(0, 8);
  const state = t.status !== 'open' ? t.status : t.turn === 'me' ? 'waiting for YOUR answer' : 'waiting for their answer';
  env.say(`Talk ${shortTalk(t)} with ${said(other)} about the ${t.subject.kind} ${said(t.subject.title ?? t.subject.id)}: ${state}`);
  for (const r of t.messages) {
    const m = r.message;
    const terms = termsLine(m.terms as Record<string, unknown> | undefined);
    env.say(`  ${r.sender === me ? 'you' : 'they'}: ${m.type}${terms ? ` (${terms})` : ''}${m.note ? ` ${said(m.note)}` : ''}`);
  }
  if (t.status === 'open' && t.moves.length) env.say(`  You can: ${t.moves.join(', ')}. For instance: answer ${shortTalk(t)} ${t.moves.includes('agree') ? 'agree' : t.moves[0]}`);
  if (t.status === 'agreed' && t.settlement) env.say(t.settlement.done ? '  Written down on your side: needs and offers already count it.' : `  Not written down yet: ${line(t.settlement.reason)}`);
}

/**
 * Taking up someone's offer settles as a need of its own, so one already
 * listed for the same thing stays up. Whether the agreement covers it is the
 * person's to say: name it, for as long as it is there.
 */
async function sayStillListed(env: KitEnv, s: Session, threads: readonly ThreadView[]): Promise<void> {
  const taken = threads.filter((t) => t.status === 'agreed' && t.subject.kind === 'offer' && t.subject.holon !== s.holon);
  if (!taken.length) return;
  const mine = (((await s.hs.getAll(s.holon, 'quests')) ?? []) as Array<Quest & Record<string, any>>).filter((r) => r?.type === 'need' && !r._deleted && (r.status === 'requested' || r.status === 'offered'));
  if (!mine.length) return;
  for (const t of taken) {
    const offer = (await s.hs.get(t.subject.holon, 'quests', t.subject.id)) as Record<string, any> | null;
    const unit = line(offer?.supply?.unit ?? 'one').toLowerCase();
    const same = (r: Record<string, any>) => r.category && line(r.category).toLowerCase() === line(offer?.category).toLowerCase() && line(r.demand?.unit ?? 'one').toLowerCase() === unit;
    for (const r of mine.filter(same)) env.say(`Your site still says it needs ${said(r.title)} [${r.id}]. If ${said(t.subject.title)} covers it: remove ${r.id}. If only partly: change ${r.id} --quantity <what is still missing>.`);
  }
}

async function talks(env: KitEnv): Promise<void> {
  await signedIn(env, async (s) => {
    const n = await negotiatorOf(env, s);
    const threads = n.threads();
    if (!threads.length) return env.say('No conversations yet.');
    const names = new Map((await sitesOf(env, s.at)).map((x) => [x.holon, x.name]));
    for (const t of threads) sayTalk(env, t, n.me, names);
    await sayStillListed(env, s, threads);
  });
}

function moveOf(type: MoveInput['type'], v: Values): MoveInput {
  const terms: Record<string, unknown> = {};
  const quantity = num(v.quantity, 'quantity');
  if (quantity !== undefined) terms.quantity = quantity;
  if (v.unit) terms.unit = line(v.unit).toLowerCase();
  if (v.when) terms.when = line(v.when);
  if (v.where) terms.where = line(v.where);
  if (v.price !== undefined) terms.price = num(v.price, 'price');
  if (v.currency) terms.currency = line(v.currency).toUpperCase();
  return { type, ...(Object.keys(terms).length ? { terms } : {}), ...(v.from ? { offer: v.from } : {}), ...(v.text ? { note: v.text.trim() } : {}) };
}

/** The negotiator's refusals are the person's to act on. */
async function tried<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw new KitError((err instanceof Error ? err.message : String(err)).replace(/^negotiation: /, ''));
  }
}

async function ask(env: KitEnv, site: string | undefined, id: string | undefined, v: Values): Promise<void> {
  if (!site || !id) throw new KitError('ask needs a site and the id of one of its needs or offers. Run look <site> to see them.');
  const move = moveOf('inquire', v);
  const input = { ...move, type: move.terms ? ('propose' as const) : ('inquire' as const) };
  if (input.type === 'inquire' && !input.note) throw new KitError('ask needs --text (a question) or --quantity (a proposal).');
  if (v.from && !move.terms) throw new KitError('--from gives one of your offers for their need: say how much with --quantity.');
  await signedIn(env, async (s) => {
    const holon = await findSite(env, s.at, site);
    const n = await negotiatorOf(env, s);
    const m = await tried(() => n.open(holon, id, input));
    env.say(`Sent: ${input.type === 'propose' ? 'a proposal' : 'a question'} about ${said(m.subject.title ?? id)}. Talk ${shortTalk(m)}. Run talks later to see the answer.`);
    if (v.from && m.subject.kind === 'offer') env.say('--from was left out: it is for answering a need. Nothing of yours was offered in exchange.');
  });
}

async function answer(env: KitEnv, talk: string | undefined, type: string | undefined, v: Values): Promise<void> {
  if (!talk || !type || !['propose', 'agree', 'decline', 'inquire'].includes(type)) throw new KitError('answer needs a talk and one of propose, agree, decline, inquire. Run talks to see them.');
  const move = moveOf(type as MoveInput['type'], v);
  if (type === 'propose' && !move.terms) throw new KitError('A proposal needs --quantity, --when or --where. To just write back, use: answer <talk> inquire --text "…"');
  await signedIn(env, async (s) => {
    const n = await negotiatorOf(env, s);
    const found = n.threads().filter((t) => t.thread.startsWith(talk));
    if (found.length !== 1) throw new KitError(found.length ? `More than one talk starts with ${talk}: use more of its id.` : `There is no talk ${talk}. Run talks to see them.`);
    await tried(() => n.send(found[0].thread, move));
    const names = new Map((await sitesOf(env, s.at)).map((x) => [x.holon, x.name]));
    const now = n.threads().find((t) => t.thread === found[0].thread)!;
    sayTalk(env, now, n.me, names);
    await sayStillListed(env, s, [now]);
  });
}

export async function runKit(argv: string[], env: KitEnv): Promise<void> {
  let values: Values;
  let words: string[];
  try {
    const p = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
    values = p.values as Values;
    words = p.positionals;
  } catch (err) {
    throw new KitError(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
  }
  const [command, a, b] = words;
  if (!command || values.help) return env.say(USAGE);
  switch (command) {
    case 'start': return start(env, values);
    case 'who': return who(env);
    case 'look': return look(env, a);
    case 'add': return add(env, a, values);
    case 'change': return change(env, a, values);
    case 'remove': return remove(env, a);
    case 'about': return about(env, values);
    case 'talks': return talks(env);
    case 'ask': return ask(env, a, b, values);
    case 'answer': return answer(env, a, b, values);
    case 'leave': return leave(env);
    case 'join': return rejoin(env);
    default: throw new KitError(`There is no command ${said(command)}.\n\n${USAGE}`);
  }
}

/** Run as a program: `node kit.mjs …`. */
export async function kitMain(): Promise<void> {
  // The relay client's own chatter is not for the person.
  console.warn = () => {};
  const env: KitEnv = { cwd: process.cwd(), home: homedir(), say: (l) => void process.stdout.write(`${l}\n`), fetch: globalThis.fetch };
  try {
    if (Number(process.versions.node.split('.')[0]) < 22) throw new KitError(`The kit needs Node 22 or newer; this is ${process.version}. Get it from https://nodejs.org`);
    await runKit(process.argv.slice(2), env);
    process.exit(0);
  } catch (err) {
    process.stderr.write(`${basename(process.argv[1] ?? 'kit.mjs')}: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
