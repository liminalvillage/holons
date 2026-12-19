// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The review page: a local web page listing what the bridge proposes, exactly
// as it would be published, with Publish and Not this buttons. It listens on
// the loopback address only. Every write needs a custom header (which a web
// page on another site cannot send without a preflight this server never
// answers) and a loopback Host (against DNS rebinding).

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { SiteOpportunity } from '@holons/core/site';
import type { Bridge } from './bridge.js';
import type { MoveInput, Negotiator } from './negotiate.js';

export interface ReviewServerOptions {
  /** What the person's notes propose; a holon's website has none. */
  bridge?: Bridge;
  /** Where the holon and its partners can help each other; the page lists them, each a start for a conversation. */
  opportunities?: () => Promise<SiteOpportunity[]>;
  /** Conversations with other agents; the page shows them when given. */
  negotiator?: Negotiator;
  port: number;
  /** Shown in the page header. */
  holonLabel?: string;
}

export const WRITE_HEADER = 'x-holons-notes';
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<any> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024) throw new Error('too large');
    chunks.push(chunk as Buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

const ids = (body: any): string[] => (Array.isArray(body?.ids) ? body.ids.map(String).slice(0, 500) : []);

/** A move as the page sends it: empty term fields left out, numbers as numbers. */
function moveOf(body: any): MoveInput {
  const terms: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body?.terms ?? {})) {
    if (v === '' || v == null) continue;
    terms[k] = k === 'quantity' || k === 'price' ? Number(v) : String(v);
  }
  return {
    type: String(body?.type ?? '') as MoveInput['type'],
    ...(Object.keys(terms).length ? { terms } : {}),
    ...(typeof body?.offer === 'string' && body.offer ? { offer: body.offer } : {}),
    ...(typeof body?.note === 'string' && body.note.trim() ? { note: body.note.trim() } : {}),
  };
}

/** A refusal the person can act on (a bad move, an unknown record) as a 400, not a crash. */
async function attempt(res: ServerResponse, fn: () => Promise<unknown>): Promise<void> {
  try {
    json(res, 200, await fn());
  } catch (err) {
    json(res, 400, { error: (err instanceof Error ? err.message : String(err)).replace(/^negotiation: /, '') });
  }
}

/** The request handler, separate from listening so tests can drive it. */
export function reviewHandler(opts: ReviewServerOptions) {
  const { bridge } = opts;
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!LOOPBACK_HOST.test(String(req.headers.host ?? ''))) return json(res, 403, { error: 'loopback only' });
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
          'x-frame-options': 'DENY',
        });
        res.end(page(opts.holonLabel ?? '', { notes: !!bridge, talks: !!opts.negotiator, market: !!opts.opportunities }));
        return;
      }
      if (opts.opportunities && req.method === 'GET' && url.pathname === '/api/opportunities') {
        return json(res, 200, { opportunities: await opts.opportunities() });
      }
      if (bridge && req.method === 'GET' && url.pathname === '/api/pending') {
        return json(res, 200, { changes: bridge.pending() });
      }
      const neg = opts.negotiator;
      if (req.method === 'GET' && url.pathname === '/api/threads') {
        return json(res, 200, neg ? { me: neg.me, threads: neg.threads() } : { me: null, threads: [] });
      }
      if (neg && req.method === 'GET' && url.pathname === '/api/offers') {
        return json(res, 200, { offers: await neg.offers() });
      }
      if (req.method === 'POST') {
        if (req.headers[WRITE_HEADER] !== '1') return json(res, 403, { error: 'missing header' });
        if (bridge && url.pathname === '/api/scan') return json(res, 200, await bridge.scan());
        if (bridge && url.pathname === '/api/approve') return json(res, 200, { outcomes: await bridge.approve(ids(await readJson(req))) });
        if (bridge && url.pathname === '/api/dismiss') return json(res, 200, { dismissed: await bridge.dismiss(ids(await readJson(req))) });
        if (neg && url.pathname === '/api/threads/open') {
          const body = await readJson(req);
          const move = moveOf(body);
          if (move.type !== 'inquire' && move.type !== 'propose') return json(res, 400, { error: 'Start with a question or a proposal.' });
          return attempt(res, () => neg.open(String(body.holon ?? '').trim(), String(body.id ?? '').trim(), move as MoveInput & { type: 'inquire' | 'propose' }));
        }
        if (neg && url.pathname === '/api/threads/send') {
          const body = await readJson(req);
          return attempt(res, () => neg.send(String(body.thread ?? ''), moveOf(body)));
        }
        if (neg && url.pathname === '/api/threads/discard-draft') {
          const body = await readJson(req);
          return attempt(res, async () => ({ discarded: await neg.discardDraft(String(body.thread ?? '')) }));
        }
      }
      json(res, 404, { error: 'not found' });
    } catch (err) {
      json(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  };
}

export function startReviewServer(opts: ReviewServerOptions): Promise<Server> {
  const server = createServer((req, res) => void reviewHandler(opts)(req, res));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', () => resolve(server));
  });
}

function page(holonLabel: string, show: { notes: boolean; talks: boolean; market: boolean }): string {
  const label = holonLabel.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${show.notes ? 'Holons notes: review' : `Desk${label ? `: ${label}` : ''}`}</title>
<style>
  :root { color-scheme: light dark; --ink: #1d2b2a; --muted: #5b6b69; --teal: #0f766e; --line: #d5dedd; --bg: #f7faf9; --card: #fff; }
  @media (prefers-color-scheme: dark) { :root { --ink: #e6efee; --muted: #9fb1af; --teal: #5eead4; --line: #2c3b3a; --bg: #101716; --card: #17201f; } }
  body { font: 16px/1.5 system-ui, sans-serif; margin: 0; background: var(--bg); color: var(--ink); }
  main { max-width: 46rem; margin: 0 auto; padding: 2rem 1rem 4rem; }
  h1 { font-size: 1.4rem; margin: 0 0 .25rem; }
  .sub { color: var(--muted); margin: 0 0 1.5rem; }
  .bar { display: flex; gap: .5rem; margin-bottom: 1rem; }
  button { font: inherit; min-height: 44px; padding: 0 1rem; border-radius: 8px; border: 1px solid var(--line); background: var(--card); color: var(--ink); cursor: pointer; }
  button.go { background: var(--teal); border-color: var(--teal); color: var(--bg); font-weight: 600; }
  button:focus-visible { outline: 3px solid var(--teal); outline-offset: 2px; }
  ul { list-style: none; padding: 0; margin: 0; display: grid; gap: .75rem; }
  li { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 1rem; }
  .kind { font-size: .8rem; text-transform: uppercase; letter-spacing: .05em; color: var(--teal); font-weight: 600; }
  h2 { font-size: 1.1rem; margin: .1rem 0 .5rem; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: .15rem .75rem; margin: 0 0 .75rem; font-size: .95rem; }
  dt { color: var(--muted); }
  .warn li { background: none; border: 0; border-radius: 0; padding: 0; }
  .warn { margin: 0 0 .75rem; padding-left: 1.1rem; color: var(--muted); font-size: .9rem; }
  .actions { display: flex; gap: .5rem; }
  .empty, #status, #tstatus { color: var(--muted); }
  section { margin-top: 3rem; }
  .meta { color: var(--muted); font-size: .9rem; margin: 0 0 .5rem; }
  .badge { display: inline-block; font-size: .8rem; padding: 0 .5rem; border-radius: 999px; border: 1px solid var(--line); margin-left: .4rem; }
  .table { border-left: 3px solid var(--teal); padding-left: .6rem; margin: .5rem 0; }
  ol.msgs { list-style: none; padding: 0; margin: .5rem 0; display: grid; gap: .35rem; font-size: .95rem; }
  ol.msgs li { background: none; border: 0; padding: 0; border-radius: 0; }
  ol.msgs b { font-weight: 600; }
  form { display: grid; gap: .5rem; margin-top: .75rem; }
  .row { display: flex; flex-wrap: wrap; gap: .5rem; }
  label { display: grid; gap: .15rem; font-size: .85rem; color: var(--muted); }
  input, select, textarea { font: inherit; color: var(--ink); background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: .4rem .5rem; min-height: 44px; box-sizing: border-box; }
  .row input { width: 8.5rem; }
  textarea { min-height: 4rem; }
  input:focus-visible, select:focus-visible, textarea:focus-visible { outline: 3px solid var(--teal); outline-offset: 1px; }
  .draft { color: var(--muted); font-size: .9rem; }
  [hidden] { display: none !important; }
</style></head>
<body><main>
${show.notes ? notesSection(label) : `<h1>${label || 'Desk'}</h1>`}
${show.market ? MARKET : ''}
${show.talks ? CONVERSATIONS : ''}
<script>
const H = { 'content-type': 'application/json', '${WRITE_HEADER}': '1' };
const $ = (s) => document.querySelector(s);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
${show.notes ? NOTES_JS : ''}
</script>${show.market ? `<script>${MARKET_JS}</script>` : ''}${show.talks ? `<script>${CONVERSATIONS_JS}</script>` : ''}
</main></body></html>`;
}

const notesSection = (label: string): string => `<h1>Proposals from your notes</h1>
<p class="sub">Nothing leaves your notes until you publish it. Each card shows exactly what others will see${label ? ` from <strong>${label}</strong>` : ''}.</p>
<div class="bar"><button id="scan">Scan notes now</button><button id="all" class="go">Publish all</button></div>
<p id="status" role="status" aria-live="polite"></p>
<ul id="list"></ul>`;

const NOTES_JS = `
const amount = (r) => { const q = r.demand || r.supply; return q ? q.quantity + ' ' + q.unit : ''; };
let current = [];
async function load() {
  const r = await fetch('/api/pending'); current = (await r.json()).changes || [];
  const list = $('#list'); list.replaceChildren();
  $('#all').disabled = !current.length;
  if (!current.length) { list.append(el('li', 'Nothing waiting. Add a line like "- #need 2 kg flour" to a note.', 'empty')); return; }
  for (const c of current) {
    const r = c.after, li = el('li');
    li.append(el('div', c.action === 'note_offer' ? 'Offer' : 'Need', 'kind'), el('h2', r.title));
    const dl = el('dl');
    const add = (k, v) => { if (v) { dl.append(el('dt', k), el('dd', String(v))); } };
    add('Amount', amount(r)); add('Category', r.category); add('Mode', r.mode);
    add('Description', r.description); add('Tags', (r.tags || []).join(', '));
    add('Expires', r.expiresAt ? new Date(r.expiresAt).toLocaleDateString() : '');
    li.append(dl);
    if (c.warnings && c.warnings.length) { const w = el('ul', null, 'warn'); c.warnings.forEach((t) => w.append(el('li', t))); li.append(w); }
    const a = el('div', null, 'actions');
    const pub = el('button', 'Publish', 'go'); pub.onclick = () => act('approve', [c.id]);
    const no = el('button', 'Not this'); no.onclick = () => act('dismiss', [c.id]);
    a.append(pub, no); li.append(a); list.append(li);
  }
}
async function act(what, ids) {
  $('#status').textContent = what === 'approve' ? 'Publishing…' : 'Removing…';
  const r = await fetch('/api/' + what, { method: 'POST', headers: H, body: JSON.stringify({ ids }) });
  const body = await r.json();
  const failed = (body.outcomes || []).filter((o) => !o.ok);
  $('#status').textContent = !r.ok ? (body.error || 'Something went wrong.') : failed.length ? failed.map((o) => o.error).join(' ') : what === 'approve' ? 'Published.' : 'Removed. It will not be proposed again.';
  load();
}
$('#all').onclick = () => act('approve', current.map((c) => c.id));
$('#scan').onclick = async () => {
  $('#status').textContent = 'Scanning…';
  const r = await (await fetch('/api/scan', { method: 'POST', headers: H })).json();
  $('#status').textContent = r.error ? r.error : 'Read ' + r.notes + ' changed note' + (r.notes === 1 ? '' : 's') + ', ' + r.proposed + ' new proposal' + (r.proposed === 1 ? '' : 's') + '.';
  load();
};
load(); setInterval(load, 15000);
`;

const MARKET = `<section aria-labelledby="market-h">
<h1 id="market-h">Opportunities</h1>
<p class="sub">Where your open needs and offers meet a partner's. Starting a conversation fills in the form below; nothing is sent until you press Send.</p>
<ul id="market"></ul>
</section>`;

const MARKET_JS = `
async function loadMarket() {
  const r = await fetch('/api/opportunities');
  const list = $('#market');
  if (!r.ok) { list.replaceChildren(el('li', 'Partners could not be read just now. Trying again shortly.', 'empty')); return; }
  const found = (await r.json()).opportunities;
  list.replaceChildren();
  if (!found.length) { list.append(el('li', 'Nothing matches right now. A need and an offer meet when their category and unit agree.', 'empty')); return; }
  for (const o of found) {
    const li = el('li'), give = o.direction === 'give';
    li.append(el('h2', give ? o.partner.name + ' needs ' + o.need.title : o.partner.name + ' offers ' + o.yield.title));
    li.append(el('p', (give ? 'You offer ' + o.yield.title : 'You need ' + o.need.title) + ': ' + o.quantity + (o.unit === 'one' ? '' : ' ' + o.unit) + ', ' + o.category, 'meta'));
    const f = $('#open');
    if (f) {
      const go = el('button', give ? 'Offer it' : 'Ask for it', 'go');
      go.onclick = async () => {
        await loadOffers();
        f.reset();
        f.elements.holon.value = o.partner.holon;
        f.elements.id.value = give ? o.need.id : o.yield.id;
        f.elements.type.value = 'propose';
        f.elements.offer.value = give ? o.yield.id : '';
        f.elements.quantity.value = o.quantity;
        f.elements.unit.value = o.unit === 'one' ? '' : o.unit;
        f.closest('details').open = true;
        f.elements.note.focus();
      };
      const a = el('div', null, 'actions'); a.append(go); li.append(a);
    }
    list.append(li);
  }
}
loadMarket(); setInterval(loadMarket, 30000);
`;

const TERM_FIELDS: Array<[string, string, string]> = [
  ['quantity', 'Amount', 'number'],
  ['unit', 'Unit', 'text'],
  ['when', 'When', 'text'],
  ['where', 'Where', 'text'],
  ['price', 'Price', 'number'],
  ['currency', 'Currency', 'text'],
  ['returnBy', 'Back by', 'date'],
];

const termInputs = TERM_FIELDS.map(([k, label, type]) => `<label>${label}<input name="${k}" type="${type}"${type === 'number' ? ' min="0" step="any"' : ''}></label>`).join('');

const CONVERSATIONS = `<section aria-labelledby="talks-h">
<h1 id="talks-h">Conversations</h1>
<p class="sub">Other people's agents write here about your needs and offers. Nothing is sent until you press Send; an agreement is written to your holon on its own, and what you agreed to give is set aside from your offer.</p>
<p id="tstatus" role="status" aria-live="polite"></p>
<ul id="threads"></ul>
<details><summary>Start a conversation about someone's need or offer</summary>
<form id="open">
<div class="row"><label>Holon<input name="holon" required></label><label>Record id<input name="id" required></label>
<label>Move<select name="type"><option value="inquire">Ask</option><option value="propose">Propose terms</option></select></label></div>
<div class="row">${termInputs}</div>
<label>If you are answering a need, give from<select name="offer"><option value="">Something not listed yet</option></select></label>
<label>Message<textarea name="note" maxlength="2000"></textarea></label>
<div><button class="go">Send</button></div>
</form></details>
</section>`;

const CONVERSATIONS_JS = `
const MOVE = { inquire: 'Ask or answer', propose: 'Propose terms', agree: 'Agree', decline: 'Decline' };
const VERB = { inquire: 'wrote', propose: 'proposed', agree: 'agreed', decline: 'declined' };
const FIELDS = ${JSON.stringify(TERM_FIELDS.map(([k]) => k))};
const short = (k) => k.slice(0, 8) + '…' + k.slice(-4);
const termsLine = (t) => { if (!t) return ''; const p = []; if (t.quantity != null) p.push(t.quantity + (t.unit ? ' ' + t.unit : '')); if (t.when) p.push(t.when); if (t.where) p.push('at ' + t.where); if (t.price != null) p.push(t.price + (t.currency ? ' ' + t.currency : '')); if (t.returnBy) p.push('back by ' + t.returnBy); return p.join(' · '); };
let offers = [];
async function loadOffers() {
  const r = await fetch('/api/offers'); if (!r.ok) return;
  offers = (await r.json()).offers;
  const sel = $('#open').elements.offer, kept = sel.value;
  while (sel.options.length > 1) sel.remove(1);
  offers.forEach((o) => { const x = el('option', o.title + ' (' + o.left + (o.unit === 'one' ? '' : ' ' + o.unit) + ' left)'); x.value = o.id; sel.append(x); });
  sel.value = offers.some((o) => o.id === kept) ? kept : '';
}
const formMove = (f) => { const terms = {}; FIELDS.forEach((k) => { if (f.elements[k] && f.elements[k].value) terms[k] = f.elements[k].value; }); return { type: f.elements.type.value, terms, note: f.elements.note.value }; };
async function post(path, body) {
  const r = await fetch(path, { method: 'POST', headers: H, body: JSON.stringify(body) });
  const out = await r.json();
  $('#tstatus').textContent = r.ok ? 'Sent.' : (out.error || 'Something went wrong.');
  if (r.ok) loadThreads(true);
  return r.ok;
}
function composer(t) {
  const f = document.createElement('form');
  const sel = el('select'); sel.name = 'type';
  t.moves.forEach((m) => { const o = el('option', MOVE[m]); o.value = m; sel.append(o); });
  const lab = el('label', 'Move'); lab.append(sel);
  const row = el('div', null, 'row'); row.append(lab);
  const terms = el('div', null, 'row'); terms.innerHTML = ${JSON.stringify(termInputs)};
  const note = el('label', 'Message'); const ta = el('textarea'); ta.name = 'note'; ta.maxLength = 2000; note.append(ta);
  const showTerms = () => { terms.hidden = sel.value !== 'propose'; };
  sel.onchange = showTerms;
  if (t.draft) {
    sel.value = t.draft.type; ta.value = t.draft.note || '';
    FIELDS.forEach((k) => { if (t.draft.terms && t.draft.terms[k] != null) terms.querySelector('[name=' + k + ']').value = t.draft.terms[k]; });
  } else if (t.table && t.moves.includes('propose')) {
    FIELDS.forEach((k) => { if (t.table.terms[k] != null) terms.querySelector('[name=' + k + ']').value = t.table.terms[k]; });
  }
  showTerms();
  const go = el('button', 'Send', 'go');
  const bar = el('div', null, 'actions'); bar.append(go);
  if (t.draft) {
    const drop = el('button', 'Discard suggestion'); drop.type = 'button';
    drop.onclick = () => post('/api/threads/discard-draft', { thread: t.thread });
    bar.append(drop);
  }
  f.append(row, terms, note, bar);
  f.onsubmit = (e) => { e.preventDefault(); const m = formMove(f); if (m.type !== 'propose') m.terms = {}; post('/api/threads/send', Object.assign({ thread: t.thread }, m)); };
  return f;
}
// A poll leaves a reply being written alone; after a send (force) the thread shows what was sent.
async function loadThreads(force) {
  const a = document.activeElement;
  if (!force && a && a.closest && a.closest('#threads form') && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT') && a.value) return;
  const r = await (await fetch('/api/threads')).json();
  const list = $('#threads'); list.replaceChildren();
  if (!r.threads.length) { list.append(el('li', 'No conversations yet.', 'empty')); return; }
  for (const t of r.threads) {
    const li = el('li');
    li.append(el('div', (t.subject.kind === 'offer' ? 'Offer' : 'Need') + (t.subject.holon ? ' in ' + t.subject.holon : ''), 'kind'));
    const h = el('h2', t.subject.title || t.subject.id);
    h.append(el('span', t.status === 'open' ? (t.turn === 'me' ? 'your turn' : 'waiting') : t.status, 'badge'));
    li.append(h, el('p', 'With ' + short(t.other), 'meta'));
    if (t.table && t.status === 'open') li.append(el('p', 'On the table, from ' + (t.table.by === r.me ? 'you' : 'them') + ': ' + termsLine(t.table.terms), 'table'));
    if (t.agreement) li.append(el('p', 'Agreed: ' + (termsLine(t.agreement.terms) || 'as discussed') + '. ' + (t.settlement ? (t.settlement.wrote ? 'Written to your holon.' : t.settlement.done ? (t.settlement.reason || 'Nothing to write on your side.') : 'Waiting: ' + (t.settlement.reason || 'not settled yet') + '.') : ''), 'table'));
    if (t.offer && t.subject.kind === 'need') { const mine = offers.find((o) => o.id === t.offer); if (mine) li.append(el('p', 'Given from your offer: ' + mine.title, 'meta')); }
    const ol = el('ol', null, 'msgs');
    for (const m of t.messages) {
      const who = m.sender === r.me ? 'You' : 'They';
      const line = el('li'); line.append(el('b', who + ' ' + VERB[m.message.type]));
      const terms = m.message.type === 'propose' ? termsLine(m.message.terms) : '';
      line.append(document.createTextNode((terms ? ' ' + terms : '') + (m.message.note ? ': ' + m.message.note : '')));
      ol.append(line);
    }
    li.append(ol);
    if (t.rejected.length) li.append(el('p', t.rejected.length + ' message(s) ignored: ' + t.rejected.map((x) => x.reason).join('; '), 'meta'));
    if (t.draft) li.append(el('p', 'Suggested reply' + (t.draft.why ? ': ' + t.draft.why : '') + '. Check it before you send.', 'draft'));
    if (t.moves.length) li.append(composer(t));
    list.append(li);
  }
}
$('#open').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = Object.assign({ holon: f.elements.holon.value, id: f.elements.id.value, offer: f.elements.offer.value }, formMove(f));
  if (body.type !== 'propose') body.terms = {};
  if (await post('/api/threads/open', body)) f.reset();
};
loadOffers(); loadThreads(); setInterval(() => { loadOffers(); loadThreads(); }, 10000);
`;
