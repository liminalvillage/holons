// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The public view as HTML: plain sections (`renderFragment`) that take the
// look of whatever site embeds them, and one whole page (`renderPage`) for a
// holon that has no website yet. Every text is escaped here.

import type { HolonSite, SiteEvent, SiteNeed, SiteYield } from '@holons/core/site';

export const SECTIONS = ['about', 'programme', 'needs', 'yields', 'opportunities', 'partners'] as const;
export type SectionName = (typeof SECTIONS)[number];

/** The sections a `show` list names, in page order; all of them when it names none we know. */
export function sectionsOf(show: string | null | undefined): SectionName[] {
  const wanted = new Set((show ?? '').split(',').map((s) => s.trim()));
  const named = SECTIONS.filter((s) => wanted.has(s));
  return named.length ? named : [...SECTIONS];
}

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const para = (s: string | undefined, cls = ''): string => (s ? `<p${cls ? ` class="${cls}"` : ''}>${esc(s)}</p>` : '');

const ZONED = /(?:Z|[+-]\d\d:?\d\d)$/;

/** When an event is, in words. A time written without a zone is the place's own and is shown as written. */
export function whenOf(e: SiteEvent, zone?: string): string {
  const timeZone = !e.allDay && ZONED.test(e.when) ? zone : undefined;
  const day = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'long', ...(timeZone ? { timeZone } : {}) });
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', ...(timeZone ? { timeZone } : {}) });
  const start = new Date(e.start);
  const from = day.format(start) + (e.allDay ? '' : `, ${time.format(start)}`);
  if (!e.ends) return from;
  const end = new Date(e.ends);
  const sameDay = day.format(end) === day.format(start);
  if (sameDay) return e.allDay ? from : `${from} to ${time.format(end)}`;
  const month = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', ...(timeZone ? { timeZone } : {}) });
  const short = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', ...(timeZone ? { timeZone } : {}) });
  return `${(month.format(start) === month.format(end) ? short : day).format(start)} to ${day.format(end)}`;
}

/** Units that are words take a plural; measures (kg, l) do not. */
const COUNTED = new Set(['minute', 'hour', 'day', 'night', 'week', 'month', 'piece', 'box', 'bag', 'seat', 'bed']);
const unitOf = (n: { quantity: number; unit: string }): string => (n.quantity !== 1 && COUNTED.has(n.unit) ? `${n.unit}${n.unit === 'box' ? 'es' : 's'}` : n.unit);

const amount = (n: { quantity: number; unit: string }): string => `<strong class="hs-amount">${esc(n.quantity)}${n.unit === 'one' ? '' : ` <span>${esc(unitOf(n))}</span>`}</strong>`;

const until = (x: { expires?: string }): string => (x.expires ? ` <span class="hs-until">until ${esc(new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' }).format(new Date(x.expires)))}</span>` : '');

const needRow = (n: SiteNeed): string => `<li class="hs-item${n.urgent ? ' hs-urgent' : ''}">${amount(n)}<div><h3>${esc(n.title)}</h3>${n.urgent ? '<p class="hs-flag">Urgent</p>' : ''}${para(n.description)}${until(n)}</div></li>`;

function modeOf(y: SiteYield): string {
  if (y.mode === 'lend') return 'To borrow';
  if (y.mode === 'sell') return y.price !== undefined ? `For sale, ${y.price}${y.currency ? ` ${y.currency}` : ''}` : 'For sale';
  return 'Free to whoever can use it';
}
const yieldRow = (y: SiteYield): string => `<li class="hs-item">${amount(y)}<div><h3>${esc(y.title)}</h3><p class="hs-mode">${esc(modeOf(y))}</p>${para(y.description)}${until(y)}</div></li>`;

const eventRow = (e: SiteEvent, zone: string | undefined, style = ''): string =>
  `<li class="hs-event"${style}><time datetime="${esc(e.when)}">${esc(whenOf(e, zone))}</time><h3>${esc(e.title)}</h3>${para(e.location, 'hs-place')}${para(e.description, 'hs-text')}</li>`;

const section = (name: SectionName, title: string, body: string): string => (body ? `<section class="hs-${name}"><h2>${esc(title)}</h2>${body}</section>` : '');
const list = (rows: string[]): string => (rows.length ? `<ul>${rows.join('')}</ul>` : '');
const linkTo = (p: { name: string; url?: string }): string => (p.url ? `<a href="${esc(p.url)}">${esc(p.name)}</a>` : esc(p.name));

function about(site: HolonSite): string {
  const genes = site.genes
    .filter((g) => g.kind !== 'terms' && (g.kind !== 'purpose' || g.cards.length))
    .map((g) => `<div class="hs-gene"><h3>${esc(g.title)}</h3>${g.kind === 'purpose' ? '' : para(g.blurb)}${g.cards.length ? `<dl>${g.cards.map((c) => `<dt>${esc(c.title)}</dt><dd>${esc(c.body)}</dd>`).join('')}</dl>` : ''}</div>`)
    .join('');
  return para(site.about, 'hs-lead') + genes;
}

function opportunities(site: HolonSite): string {
  return list(
    site.opportunities.map((o) => {
      const said = o.direction === 'give' ? `${linkTo(o.partner)} needs ${esc(o.need.title)}. We offer ${esc(o.yield.title)}.` : `We need ${esc(o.need.title)}. ${linkTo(o.partner)} offers ${esc(o.yield.title)}.`;
      return `<li class="hs-item">${amount(o)}<p>${said}</p></li>`;
    }),
  );
}

function partners(site: HolonSite): string {
  return list(
    site.partners.map((p) => {
      const next = p.programme[0];
      const says = [p.needs.length && `Needs ${p.needs.slice(0, 4).map((n) => n.title).join(', ')}.`, p.yields.length && `Offers ${p.yields.slice(0, 4).map((y) => y.title).join(', ')}.`, next && `Next: ${next.title}, ${whenOf(next, site.timezone)}.`];
      return `<li class="hs-partner"><h3>${linkTo(p)}</h3>${says.map((s) => (s ? para(s) : '')).join('')}</li>`;
    }),
  );
}

function render(site: HolonSite, name: SectionName): string {
  switch (name) {
    case 'about': return section(name, `About ${site.name}`, about(site));
    case 'programme': return section(name, 'Programme', list(site.programme.map((e) => eventRow(e, site.timezone))));
    case 'needs': return section(name, 'What we need', list(site.needs.map(needRow)));
    case 'yields': return section(name, 'What we offer', list(site.yields.map(yieldRow)));
    case 'opportunities': return section(name, 'Where we can help each other', opportunities(site));
    case 'partners': return section(name, 'Partners', partners(site));
  }
}

/** The named sections as plain HTML; an empty one is left out. */
export const renderFragment = (site: HolonSite, show: readonly SectionName[] = SECTIONS): string => show.map((s) => render(site, s)).join('\n');

// ── The season ─────────────────────────────────────────────────────────────

const DAY = 86_400_000;
/** How much of the season's width one event's words take, so neighbours step down a lane. */
const LABEL = 0.2;

/** The programme drawn along the season it spans: months across, each event hanging from its date. */
export function season(site: HolonSite): string {
  if (!site.programme.length) return '';
  const read = new Date(site.read);
  const from = new Date(read.getFullYear(), read.getMonth(), 1).getTime();
  const last = new Date(site.programme.at(-1)!.start);
  const to = new Date(last.getFullYear(), last.getMonth() + 1, 1).getTime();
  const at = (t: number): number => (t - from) / (to - from);
  const pct = (x: number): string => `${Math.round(x * 1000) / 10}%`;

  const months: string[] = [];
  for (let d = new Date(from); d.getTime() < to; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    months.push(`<span style="left:${pct(at(d.getTime()))}">${esc(new Intl.DateTimeFormat('en-GB', { month: 'long' }).format(d))}</span>`);
  }
  const lanes: number[] = [];
  const rows = site.programme.map((e) => {
    const x = at(new Date(e.start).getTime());
    const left = Math.min(x, 1 - LABEL);
    let lane = lanes.findIndex((end) => end <= left);
    if (lane < 0) lane = lanes.length;
    lanes[lane] = left + LABEL;
    return eventRow(e, site.timezone, ` style="--at:${pct(x)};--left:${pct(left)};--lane:${lane}"`);
  });
  const today = at(Math.floor(read.getTime() / DAY) * DAY);
  return `<section class="season"><h2>Programme</h2><div class="months" aria-hidden="true">${months.join('')}<i style="left:${pct(Math.max(0, today))}"></i></div><ul style="--lanes:${lanes.length}">${rows.join('')}</ul></section>`;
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
export function renderPage(site: HolonSite, opts: { base?: string } = {}): string {
  const ground = /^#[0-9a-f]{6}$/i.test(site.color ?? '') ? site.color! : '#1f5f4a';
  const on = inkOn(ground);
  const deep = on === '#ffffff' ? ground : `color-mix(in srgb,${ground} 45%,#000)`;
  const base = esc(opts.base ?? '');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(site.name)}</title><meta name="description" content="${esc(site.about.slice(0, 280))}">
<link rel="alternate" type="text/markdown" href="${base}/llms.txt" title="For language models"><link rel="alternate" type="application/json" href="${base}/holon.json">
<style>:root{--ground:${ground};--on:${on};--deep:${deep}}${CSS}</style></head>
<body><header><div class="wrap"><h1>${esc(site.name)}</h1>${para(site.about, 'lead')}${season(site)}</div></header>
<main><div class="wrap">${renderFragment({ ...site, about: '' }, ['needs', 'yields', 'opportunities', 'about', 'partners'])}</div></main>
<footer><div class="wrap"><p>This page is kept by the people of ${esc(site.name)} in their holon. Also available <a href="${base}/llms.txt">for language models</a> and <a href="${base}/holon.json">as data</a>.</p></div></footer>
</body></html>`;
}
