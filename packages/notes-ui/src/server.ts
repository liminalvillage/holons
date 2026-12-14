// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The review page: a local web page listing what the bridge proposes, exactly
// as it would be published, with Publish and Not this buttons. It listens on
// the loopback address only. Every write needs a custom header (which a web
// page on another site cannot send without a preflight this server never
// answers) and a loopback Host (against DNS rebinding).

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Bridge } from './bridge.js';

export interface ReviewServerOptions {
  bridge: Bridge;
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
        res.end(page(opts.holonLabel ?? ''));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/pending') {
        return json(res, 200, { changes: bridge.pending() });
      }
      if (req.method === 'POST') {
        if (req.headers[WRITE_HEADER] !== '1') return json(res, 403, { error: 'missing header' });
        if (url.pathname === '/api/scan') return json(res, 200, await bridge.scan());
        if (url.pathname === '/api/approve') return json(res, 200, { outcomes: await bridge.approve(ids(await readJson(req))) });
        if (url.pathname === '/api/dismiss') return json(res, 200, { dismissed: await bridge.dismiss(ids(await readJson(req))) });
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

function page(holonLabel: string): string {
  const label = holonLabel.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Holons notes: review</title>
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
  .empty, #status { color: var(--muted); }
</style></head>
<body><main>
<h1>Proposals from your notes</h1>
<p class="sub">Nothing leaves your notes until you publish it. Each card shows exactly what others will see${label ? ` from <strong>${label}</strong>` : ''}.</p>
<div class="bar"><button id="scan">Scan notes now</button><button id="all" class="go">Publish all</button></div>
<p id="status" role="status" aria-live="polite"></p>
<ul id="list"></ul>
<script>
const H = { 'content-type': 'application/json', '${WRITE_HEADER}': '1' };
const $ = (s) => document.querySelector(s);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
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
</script>
</main></body></html>`;
}
