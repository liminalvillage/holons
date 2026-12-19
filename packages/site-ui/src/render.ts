// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The public view as HTML: plain sections (`renderFragment`) that take the
// look of whatever site embeds them, and one whole page (`renderPage`) for a
// holon that has no website yet. Every text is escaped here. A group chat
// (`site.chat`, checked by core) is linked wherever people may want to talk:
// its own `talk` section, the page's header, each match and each partner.

import { upNext, type HolonSite, type SiteEvent, type SiteNeed, type SiteYield } from '@holons/core/site';
import { wordsFor, type Words } from './words.js';

export const SECTIONS = ['about', 'talk', 'programme', 'needs', 'yields', 'opportunities', 'partners'] as const;
export type SectionName = (typeof SECTIONS)[number];

/** The sections a `show` list names, in its order; all of them, in page order, when it names none we know. */
export function sectionsOf(show: string | null | undefined): SectionName[] {
  const named = [...new Set((show ?? '').split(',').map((s) => s.trim()))].filter((s): s is SectionName => (SECTIONS as readonly string[]).includes(s));
  return named.length ? named : [...SECTIONS];
}

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const para = (s: string | undefined, cls = ''): string => (s ? `<p${cls ? ` class="${cls}"` : ''}>${esc(s)}</p>` : '');

const EN = wordsFor('en');

const ZONED = /(?:Z|[+-]\d\d:?\d\d)$/;

/** When an event is, in words. A time written without a zone is the place's own and is shown as written. */
export function whenOf(e: SiteEvent, zone?: string, w: Words = EN): string {
  const timeZone = !e.allDay && ZONED.test(e.when) ? zone : undefined;
  const day = new Intl.DateTimeFormat(w.locale, { weekday: 'short', day: 'numeric', month: 'long', ...(timeZone ? { timeZone } : {}) });
  const time = new Intl.DateTimeFormat(w.locale, { hour: '2-digit', minute: '2-digit', ...(timeZone ? { timeZone } : {}) });
  const start = new Date(e.start);
  const from = day.format(start) + (e.allDay ? '' : `, ${time.format(start)}`);
  if (!e.ends) return from;
  const end = new Date(e.ends);
  const sameDay = day.format(end) === day.format(start);
  if (sameDay) return e.allDay ? from : `${from} ${w.to} ${time.format(end)}`;
  const month = new Intl.DateTimeFormat(w.locale, { month: 'long', year: 'numeric', ...(timeZone ? { timeZone } : {}) });
  const short = new Intl.DateTimeFormat(w.locale, { weekday: 'short', day: 'numeric', ...(timeZone ? { timeZone } : {}) });
  return `${(month.format(start) === month.format(end) ? short : day).format(start)} ${w.to} ${day.format(end)}`;
}

function unitOf(n: { quantity: number; unit: string }, w: Words): string {
  const word = Object.hasOwn(w.units, n.unit) ? w.units[n.unit] : undefined;
  return word ? word[n.quantity === 1 ? 0 : 1] : n.unit;
}

const amount = (n: { quantity: number; unit: string }, w: Words): string => `<strong class="hs-amount">${esc(n.quantity)}${n.unit === 'one' ? '' : ` <span>${esc(unitOf(n, w))}</span>`}</strong>`;

const until = (x: { expires?: string }, w: Words): string => (x.expires ? ` <span class="hs-until">${esc(w.until(new Intl.DateTimeFormat(w.locale, { day: 'numeric', month: 'long' }).format(new Date(x.expires))))}</span>` : '');

const needRow = (n: SiteNeed, w: Words): string => `<li class="hs-item${n.urgent ? ' hs-urgent' : ''}">${amount(n, w)}<div><h3>${esc(n.title)}</h3>${n.urgent ? `<p class="hs-flag">${esc(w.urgent)}</p>` : ''}${para(n.description)}${until(n, w)}</div></li>`;

function modeOf(y: SiteYield, w: Words): string {
  if (y.mode === 'lend') return w.lend;
  if (y.mode === 'sell') return y.price !== undefined ? `${w.sell}, ${y.price}${y.currency ? ` ${y.currency}` : ''}` : w.sell;
  return w.give;
}
const yieldRow = (y: SiteYield, w: Words): string => `<li class="hs-item">${amount(y, w)}<div><h3>${esc(y.title)}</h3><p class="hs-mode">${esc(modeOf(y, w))}</p>${para(y.description)}${until(y, w)}</div></li>`;

const eventRow = (e: SiteEvent, zone: string | undefined, w: Words = EN, style = ''): string =>
  `<li class="hs-event"${style}><time datetime="${esc(e.when)}">${esc(whenOf(e, zone, w))}</time><h3>${esc(e.title)}</h3>${e.repeats ? para(w.every[e.repeats], 'hs-repeats') : ''}${para(e.location, 'hs-place')}${para(e.description, 'hs-text')}</li>`;

const section = (name: SectionName, title: string, body: string): string => (body ? `<section class="hs-${name}"><h2>${esc(title)}</h2>${body}</section>` : '');
const list = (rows: string[]): string => (rows.length ? `<ul>${rows.join('')}</ul>` : '');
const linkTo = (p: { name: string; url?: string }): string => (p.url ? `<a href="${esc(p.url)}">${esc(p.name)}</a>` : esc(p.name));

const onTelegram = (chat: string): boolean => /^https:\/\/t\.me\//.test(chat);

/** A link to a group chat, with `on Telegram` after the words when it goes there. */
export function chatLinkHtml(chat: string, words: string, w: Words = EN, telegram = true): string {
  return `<a class="hs-chat" href="${esc(chat)}" rel="noopener">${esc(words)}${telegram && onTelegram(chat) ? ` ${esc(w.onTelegram)}` : ''}</a>`;
}

/** The `talk` section has no heading: it is one link, and says what it is. */
const talk = (site: HolonSite, w: Words): string => (site.chat ? `<section class="hs-talk"><p>${chatLinkHtml(site.chat, w.talkWithUs, w)}</p></section>` : '');

function about(site: HolonSite): string {
  const genes = site.genes
    .filter((g) => g.kind !== 'terms' && (g.kind !== 'purpose' || g.cards.length))
    .map((g) => `<div class="hs-gene"><h3>${esc(g.title)}</h3>${g.kind === 'purpose' ? '' : para(g.blurb)}${g.cards.length ? `<dl>${g.cards.map((c) => `<dt>${esc(c.title)}</dt><dd>${esc(c.body)}</dd>`).join('')}</dl>` : ''}</div>`)
    .join('');
  return para(site.about, 'hs-lead') + genes;
}

function opportunities(site: HolonSite, w: Words): string {
  return list(
    site.opportunities.map((o) => {
      const [need, offer] = [esc(o.need.title), esc(o.yield.title)];
      const chat = o.partner.chat ? ` · ${chatLinkHtml(o.partner.chat, w.talkAboutThis, w, false)}` : '';
      return `<li class="hs-item">${amount(o, w)}<p>${o.direction === 'give' ? w.theyNeed(linkTo(o.partner), need, offer) : w.weNeed(need, linkTo(o.partner), offer)}${chat}</p></li>`;
    }),
  );
}

function partners(site: HolonSite, w: Words): string {
  const titles = (rows: Array<{ title: string }>): string => rows.slice(0, 4).map((r) => r.title).join(', ');
  return list(
    site.partners.map((p) => {
      const next = p.programme[0];
      const says = [p.needs.length && w.partnerNeeds(titles(p.needs)), p.yields.length && w.partnerOffers(titles(p.yields)), next && w.next(`${next.title}, ${whenOf(next, site.timezone, w)}`)];
      return `<li class="hs-partner"><h3>${linkTo(p)}</h3>${says.map((s) => (s ? para(s) : '')).join('')}${p.chat ? `<p>${chatLinkHtml(p.chat, w.talkWithThem, w)}</p>` : ''}</li>`;
    }),
  );
}

function render(site: HolonSite, name: SectionName, w: Words): string {
  switch (name) {
    case 'about': return section(name, w.about(site.name), about(site));
    case 'talk': return talk(site, w);
    case 'programme': return section(name, w.programme, list(upNext(site.programme).map((e) => eventRow(e, site.timezone, w))));
    case 'needs': return section(name, w.needs, list(site.needs.map((n) => needRow(n, w))));
    case 'yields': return section(name, w.yields, list(site.yields.map((y) => yieldRow(y, w))));
    case 'opportunities': return section(name, w.opportunities, opportunities(site, w));
    case 'partners': return section(name, w.partners, partners(site, w));
  }
}

/** The named sections as plain HTML, in a language we have words for (else English); an empty one is left out. */
export const renderFragment = (site: HolonSite, show: readonly SectionName[] = SECTIONS, lang?: string | null): string => show.map((s) => render(site, s, wordsFor(lang))).join('\n');

// ── The season ─────────────────────────────────────────────────────────────

const DAY = 86_400_000;
/** How much of the season's width one event's words take, so neighbours step down a lane. */
const LABEL = 0.2;

/** The programme drawn along the season it spans: months across, each event hanging from its date. */
export function season(site: HolonSite, w: Words = EN): string {
  const programme = upNext(site.programme);
  if (!programme.length) return '';
  const read = new Date(site.read);
  const from = new Date(read.getFullYear(), read.getMonth(), 1).getTime();
  const last = new Date(programme.at(-1)!.start);
  const to = new Date(last.getFullYear(), last.getMonth() + 1, 1).getTime();
  const at = (t: number): number => (t - from) / (to - from);
  const pct = (x: number): string => `${Math.round(x * 1000) / 10}%`;

  const months: string[] = [];
  for (let d = new Date(from); d.getTime() < to; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    months.push(`<span style="left:${pct(at(d.getTime()))}">${esc(new Intl.DateTimeFormat(w.locale, { month: 'long' }).format(d))}</span>`);
  }
  const lanes: number[] = [];
  const rows = programme.map((e) => {
    const x = at(new Date(e.start).getTime());
    const left = Math.min(x, 1 - LABEL);
    let lane = lanes.findIndex((end) => end <= left);
    if (lane < 0) lane = lanes.length;
    lanes[lane] = left + LABEL;
    return eventRow(e, site.timezone, w, ` style="--at:${pct(x)};--left:${pct(left)};--lane:${lane}"`);
  });
  const today = at(Math.floor(read.getTime() / DAY) * DAY);
  return `<section class="season"><h2>${esc(w.programme)}</h2><div class="months" aria-hidden="true">${months.join('')}<i style="left:${pct(Math.max(0, today))}"></i></div><ul style="--lanes:${lanes.length}">${rows.join('')}</ul></section>`;
}

/** Black or white, whichever reads better on `#rrggbb`. */
export function inkOn(color: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.05 ? '#ffffff' : '#000000';
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;font:1.0625rem/1.55 Seravek,"Gill Sans Nova",Ubuntu,Calibri,"DejaVu Sans",sans-serif;color:#1c2321;background:#fff;-webkit-text-size-adjust:100%}
h1,h2,h3,p,ul,dl,dd{margin:0;padding:0}ul{list-style:none}
a{color:inherit;text-underline-offset:.18em}a:focus-visible{outline:3px solid currentColor;outline-offset:3px}
.wrap{max-width:74rem;margin:0 auto;padding:0 clamp(1.25rem,4vw,3rem)}
header{background:var(--ground);color:var(--on);padding:clamp(2rem,6vw,4.5rem) 0 clamp(2rem,4vw,3.5rem)}
h1{font-size:clamp(2.75rem,9vw,6.5rem);line-height:.95;font-weight:600;letter-spacing:-.025em;text-wrap:balance}
header .lead{font-size:clamp(1.15rem,2.2vw,1.5rem);line-height:1.4;max-width:38ch;margin-top:1.25rem}
header .talk{margin-top:1rem;font-weight:600}
h2{font-size:clamp(1.5rem,3vw,2.1rem);line-height:1.15;font-weight:600;letter-spacing:-.01em}
h3{font-size:1.0625rem;line-height:1.3;font-weight:600}
.season{margin-top:clamp(2.5rem,6vw,4.5rem)}
.season .months{display:none}
.season li{padding:.9rem 0;border-top:1px solid color-mix(in srgb,var(--on) 35%,transparent)}.season ul{margin-top:1rem}
.season time{font-variant-numeric:tabular-nums}
main{padding:clamp(2.5rem,6vw,5rem) 0}
main>.wrap{display:grid;gap:clamp(2.5rem,5vw,4.5rem) clamp(2rem,6vw,5rem)}
main section>ul{margin-top:1.25rem}
.hs-item{display:grid;grid-template-columns:6.5rem 1fr;gap:1rem;align-items:baseline;padding:.8rem 0;border-top:1px solid #d9dfdc}
.hs-amount{font-size:1.9rem;line-height:1;font-weight:600;font-variant-numeric:tabular-nums;color:var(--deep)}.hs-amount span{font-size:1rem;font-weight:400}
.hs-mode,.hs-until{color:#52605b}.hs-flag{font-weight:600;color:#a3120a}
.hs-gene{margin-top:1.75rem;max-width:62ch}.hs-gene dt{font-weight:600;margin-top:.75rem}
.hs-opportunities{background:color-mix(in srgb,var(--ground) 12%,#fff);padding:clamp(1.25rem,3vw,2.25rem)}.hs-opportunities .hs-item{border-color:color-mix(in srgb,var(--ground) 35%,#fff)}
.hs-partner{padding:.8rem 0;border-top:1px solid #d9dfdc}
footer{border-top:1px solid #d9dfdc;padding:1.5rem 0 2.5rem;color:#52605b}
@media(min-width:56rem){
main>.wrap{grid-template-columns:1fr 1fr}.hs-opportunities,.hs-about{grid-column:1/-1}
.hs-about{display:grid;grid-template-columns:repeat(auto-fit,minmax(18rem,1fr));gap:0 3rem}.hs-about h2{grid-column:1/-1}
.season .months{display:block;position:relative;height:2rem;margin-top:1.5rem;border-bottom:2px solid var(--on)}
.months span{position:absolute;bottom:.35rem}.months i{position:absolute;bottom:-7px;width:12px;height:12px;border-radius:50%;background:var(--on);margin-left:-6px}
.season ul{position:relative;margin:0;height:calc(var(--lanes)*9.5rem + .5rem)}
.season li{position:absolute;left:var(--left);top:calc(var(--lane)*9.5rem);width:19%;height:9.5rem;padding:1.1rem 0 0;border:0;overflow:hidden}
.season li::before{content:"";position:absolute;top:0;left:0;width:2px;height:.8rem;background:var(--on)}
.season .hs-text{display:none}
}`;

/** A whole page for a holon without a website: its colour, its season, what it needs and offers. */
export function renderPage(site: HolonSite, opts: { base?: string; lang?: string } = {}): string {
  const w = wordsFor(opts.lang);
  const ground = /^#[0-9a-f]{6}$/i.test(site.color ?? '') ? site.color! : '#1f5f4a';
  const on = inkOn(ground);
  const deep = on === '#ffffff' ? ground : `color-mix(in srgb,${ground} 45%,#000)`;
  const base = esc(opts.base ?? '');
  return `<!DOCTYPE html>
<html lang="${w.locale.slice(0, 2)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(site.name)}</title><meta name="description" content="${esc(site.about.slice(0, 280))}">
<link rel="alternate" type="text/markdown" href="${base}/llms.txt" title="For language models"><link rel="alternate" type="application/json" href="${base}/holon.json">
<style>:root{--ground:${ground};--on:${on};--deep:${deep}}${CSS}</style></head>
<body><header><div class="wrap"><h1>${esc(site.name)}</h1>${para(site.about, 'lead')}${site.chat ? `<p class="talk">${chatLinkHtml(site.chat, w.talkWithUs, w)}</p>` : ''}${season(site, w)}</div></header>
<main><div class="wrap">${renderFragment({ ...site, about: '' }, ['needs', 'yields', 'opportunities', 'about', 'partners'], opts.lang)}</div></main>
<footer><div class="wrap"><p>${w.keptBy(esc(site.name), `${base}/llms.txt`, `${base}/holon.json`)}</p></div></footer>
</body></html>`;
}
