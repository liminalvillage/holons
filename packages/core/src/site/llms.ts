// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The site for language models: one Markdown file (the llms.txt format,
// https://llmstxt.org) with everything the pages say, so an assistant asked
// about the organization answers from what its holon says today.
//
// Every title and text in it was written by someone, partners included.
// Each is kept to one line, so nobody's text can pass for a heading or a
// section of this file.

import { upNext } from './build.js';
import type { HolonSite, SiteEvent, SiteNeed, SiteYield } from './types.js';

const line = (s: string): string => s.replace(/\s+/g, ' ').trim();

const amount = (quantity: number, unit: string): string => (unit === 'one' ? (quantity === 1 ? '' : `${quantity}`) : `${quantity} ${unit}`);

const join = (...parts: Array<string | undefined | false>): string => parts.filter(Boolean).join('; ');

const eventLine = (e: SiteEvent): string => `- ${line(e.when)}${e.repeats ? ` (repeats ${e.repeats})` : ''}: ${line(e.title)}${e.location ? ` (${line(e.location)})` : ''}${e.description ? `. ${line(e.description)}` : ''}`;

function needLine(n: SiteNeed): string {
  const facts = join(amount(n.quantity, n.unit), n.category && line(n.category), n.urgent && 'urgent', n.expires && `until ${n.expires.slice(0, 10)}`);
  return `- ${line(n.title)}${facts ? ` (${facts})` : ''}${n.description ? `. ${line(n.description)}` : ''}`;
}

function yieldLine(y: SiteYield): string {
  const how = y.mode === 'sell' ? (y.price !== undefined ? `for sale at ${y.price}${y.currency ? ` ${line(y.currency)}` : ''}` : 'for sale') : y.mode === 'lend' ? 'to borrow' : 'given freely';
  const facts = join(amount(y.quantity, y.unit), y.category && line(y.category), how, y.expires && `until ${y.expires.slice(0, 10)}`);
  return `- ${line(y.title)} (${facts})${y.description ? `. ${line(y.description)}` : ''}`;
}

const section = (title: string, lines: string[], level = 2): string[] => (lines.length ? [`${'#'.repeat(level)} ${title}`, '', ...lines, ''] : []);

export function siteLlmsTxt(site: HolonSite): string {
  const out: string[] = [`# ${line(site.name)}`, ''];
  if (site.about) out.push(`> ${line(site.about)}`, '');
  out.push(`Read ${site.read} from the holon ${site.holon}. Dates are as the organization wrote them${site.timezone ? `, in ${site.timezone}` : ''}.`, '');
  if (site.chat) out.push(`Talk with us: ${site.chat}`, '');

  for (const g of site.genes) {
    if (g.kind === 'purpose' && !g.cards.length) continue; // already the summary above
    out.push(...section(line(g.title), [...(g.blurb && g.kind !== 'purpose' ? [line(g.blurb), ''] : []), ...g.cards.map((c) => `- ${line(c.title)}${c.body ? `: ${line(c.body)}` : ''}`)]));
  }
  out.push(...section('Programme', upNext(site.programme).map(eventLine)));
  out.push(...section('What we need', site.needs.map(needLine)));
  out.push(...section('What we offer', site.yields.map(yieldLine)));
  out.push(
    ...section(
      'Opportunities with partners',
      site.opportunities.map((o) => {
        const what = join(amount(o.quantity, o.unit), line(o.category));
        return o.direction === 'give'
          ? `- ${line(o.partner.name)} needs "${line(o.need.title)}"; we offer "${line(o.yield.title)}" (${what})`
          : `- We need "${line(o.need.title)}"; ${line(o.partner.name)} offers "${line(o.yield.title)}" (${what})`;
      }),
    ),
  );
  for (const p of site.partners) {
    out.push(`## Partner: ${line(p.name)}`, '');
    if (p.url) out.push(`Website: ${p.url} (for models: ${p.url}/llms.txt)`, '');
    if (p.chat) out.push(`Chat: ${p.chat}`, '');
    out.push(...section('Programme', upNext(p.programme).map(eventLine), 3), ...section('Needs', p.needs.map(needLine), 3), ...section('Offers', p.yields.map(yieldLine), 3));
  }
  return `${out.join('\n').trimEnd()}\n`;
}
