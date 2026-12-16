// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The meeting place as people see it, on a phone or on the wall of a
// workshop: what to say to Claude, what the sites can do for each other, and
// who is here. It reloads itself. Every text in it is escaped here.

import { upNext, type HolonSite } from '@holons/core/site';
import { chatLinkHtml, inkOn, whenOf } from './render.js';
import { wordsFor, type Words } from './words.js';

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const linkTo = (p: { name: string; url?: string }): string => (p.url ? `<a href="${esc(p.url)}">${esc(p.name)}</a>` : esc(p.name));
const names = (rows: Array<{ title: string }>, w: Words, n = 5): string => `${rows.slice(0, n).map((r) => esc(r.title)).join(', ')}${rows.length > n ? esc(w.meeting.more(rows.length - n)) : ''}`;

const CSS = `
*{box-sizing:border-box}
body{margin:0;font:1.125rem/1.5 Seravek,"Gill Sans Nova",Ubuntu,Calibri,"DejaVu Sans",sans-serif;color:#1c2321;background:#fff;-webkit-text-size-adjust:100%}
h1,h2,h3,p,ul,dl,dd{margin:0;padding:0}ul{list-style:none}
a{color:inherit;text-underline-offset:.18em}a:focus-visible{outline:3px solid currentColor;outline-offset:3px}
.wrap{max-width:74rem;margin:0 auto;padding:0 clamp(1.25rem,4vw,3rem)}
header{background:#1f5f4a;color:#fff;padding:clamp(2rem,5vw,4rem) 0}
h1{font-size:clamp(2.25rem,6vw,4.5rem);line-height:1;font-weight:600;letter-spacing:-.02em;text-wrap:balance}
header p{margin-top:1.5rem;max-width:44ch}
header code{display:block;margin-top:.75rem;padding:1rem 1.25rem;background:#fff;color:#1c2321;font:600 clamp(1.05rem,2.4vw,1.6rem)/1.35 ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere;user-select:all}
h2{font-size:clamp(1.5rem,3vw,2.1rem);line-height:1.15;font-weight:600}
main.wrap{padding-block:clamp(2rem,5vw,4rem);display:grid;gap:clamp(2.5rem,5vw,4rem)}
.meets li{padding:.8rem 0;border-top:1px solid #d9dfdc}.meets ul{margin-top:1rem}
.sites{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,20rem),1fr));gap:1.5rem;margin-top:1.25rem}
.sites li{border:1px solid #d9dfdc}
.sites h3{background:var(--ground);color:var(--on);padding:.9rem 1.1rem;font-size:1.3rem;line-height:1.2;font-weight:600;overflow-wrap:anywhere}
.sites div{padding:1rem 1.1rem 1.2rem}
.sites dl{margin-top:.75rem}.sites dt{font-weight:600;margin-top:.6rem}
.talk{margin-top:.75rem;font-weight:600}
footer{border-top:1px solid #d9dfdc;padding:1.5rem 0 2.5rem;color:#52605b}`;

function card(s: HolonSite, w: Words): string {
  const ground = /^#[0-9a-f]{6}$/i.test(s.color ?? '') ? s.color! : '#dfe7e3';
  const next = upNext(s.programme).slice(0, 3).map((e) => `<dd>${esc(whenOf(e, s.timezone, w))}: ${esc(e.title)}</dd>`).join('');
  const rows = [next && `<dt>${esc(w.meeting.comingUp)}</dt>${next}`, s.yields.length && `<dt>${esc(w.meeting.offers)}</dt><dd>${names(s.yields, w)}</dd>`, s.needs.length && `<dt>${esc(w.meeting.needs)}</dt><dd>${names(s.needs, w)}</dd>`].filter(Boolean).join('');
  const chat = s.chat ? `<p class="talk">${chatLinkHtml(s.chat, w.talkWithThem, w)}</p>` : '';
  return `<li style="--ground:${ground};--on:${inkOn(ground)}"><h3>${linkTo(s)}</h3><div><p>${esc(s.about)}</p>${rows ? `<dl>${rows}</dl>` : ''}${chat}</div></li>`;
}

export function renderMeeting(m: { title: string; url: string; sites: readonly HolonSite[]; lang?: string; chat?: string }): string {
  const w = wordsFor(m.lang);
  const t = w.meeting;
  // Each match is seen from both of its sites: say it once, from the giver's.
  const meets = m.sites.flatMap((s) => s.opportunities.filter((o) => o.direction === 'give').map((o) => ({ giver: s, o })));
  const amount = (o: { quantity: number; unit: string }) => (o.unit === 'one' ? `${o.quantity}` : `${o.quantity} ${o.unit}`);
  return `<!DOCTYPE html>
<html lang="${w.locale.slice(0, 2)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="20">
<title>${esc(m.title)}</title><link rel="alternate" type="text/markdown" href="/guide.md" title="For Claude">
<style>${CSS}</style></head>
<body><header><div class="wrap"><h1>${esc(m.title)}</h1><p>${esc(t.say)}</p><code>${esc(t.invitation(m.url))}</code>${m.chat ? `<p class="talk">${chatLinkHtml(m.chat, t.talkWithEveryone, w)}</p>` : ''}</div></header>
<main class="wrap">
<section><h2>${esc(t.sites(m.sites.length))}</h2>${m.sites.length ? `<ul class="sites">${m.sites.map((s) => card(s, w)).join('')}</ul>` : ''}</section>
${meets.length ? `<section class="meets"><h2>${esc(w.opportunities)}</h2><ul>${meets.map(({ giver, o }) => `<li>${t.meets(linkTo(o.partner), `${esc(o.need.title)} (${esc(amount(o))})`, linkTo(giver), esc(o.yield.title))}</li>`).join('')}</ul></section>` : ''}
</main>
<footer><div class="wrap"><p>${esc(t.foot)} <a href="/guide.md">${esc(t.guide)}</a></p></div></footer>
</body></html>`;
}
