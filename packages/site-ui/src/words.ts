// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The few words the sections add around a holon's own, per language.

import type { SiteEvent } from '@holons/core/site';

export interface Words {
  /** For dates. */
  locale: string;
  about(name: string): string;
  programme: string;
  needs: string;
  yields: string;
  opportunities: string;
  partners: string;
  every: Record<NonNullable<SiteEvent['repeats']>, string>;
  /** Between a start and an end. */
  to: string;
  until(day: string): string;
  urgent: string;
  lend: string;
  sell: string;
  give: string;
  /** Who and what come ready-made as HTML. */
  theyNeed(who: string, need: string, offer: string): string;
  weNeed(need: string, who: string, offer: string): string;
  partnerNeeds(list: string): string;
  partnerOffers(list: string): string;
  next(event: string): string;
  /** A link to the site's group chat, and to a partner's. */
  talkWithUs: string;
  talkWithThem: string;
  /** After a chat link that goes to Telegram. */
  onTelegram: string;
  /** After a match, to the partner's chat. */
  talkAboutThis: string;
  /** The foot of a page served here; links come ready-made as HTML. */
  keptBy(name: string, llms: string, data: string): string;
  /** The meeting place's own page. */
  meeting: {
    say: string;
    invitation(url: string): string;
    sites(n: number): string;
    comingUp: string;
    offers: string;
    needs: string;
    more(n: number): string;
    meets(who: string, need: string, giver: string, offer: string): string;
    foot: string;
    guide: string;
    /** The meeting place's own group chat. */
    talkWithEveryone: string;
  };
  /** Units that are words, one and many; measures (kg, l) are as they are. */
  units: Record<string, [string, string]>;
}

const en: Words = {
  locale: 'en-GB',
  about: (name) => `About ${name}`,
  programme: 'Programme',
  needs: 'What we need',
  yields: 'What we offer',
  opportunities: 'Where we can help each other',
  partners: 'Partners',
  every: { daily: 'Every day', weekly: 'Every week', biweekly: 'Every two weeks', monthly: 'Every month', quarterly: 'Every three months', sixmonths: 'Every six months', yearly: 'Every year' },
  to: 'to',
  until: (day) => `until ${day}`,
  urgent: 'Urgent',
  lend: 'To borrow',
  sell: 'For sale',
  give: 'Free to whoever can use it',
  theyNeed: (who, need, offer) => `${who} needs ${need}. We offer ${offer}.`,
  weNeed: (need, who, offer) => `We need ${need}. ${who} offers ${offer}.`,
  partnerNeeds: (list) => `Needs ${list}.`,
  partnerOffers: (list) => `Offers ${list}.`,
  next: (event) => `Next: ${event}.`,
  talkWithUs: 'Talk with us',
  talkWithThem: 'Talk with them',
  onTelegram: 'on Telegram',
  talkAboutThis: 'talk about this',
  keptBy: (name, llms, data) => `This page is kept by the people of ${name} in their holon. Also available <a href="${llms}">for language models</a> and <a href="${data}">as data</a>.`,
  meeting: {
    say: 'To put your site here, open your folder in Claude Code and say:',
    invitation: (url) => `Read ${url} and help me put my website there.`,
    sites: (n) => (n === 0 ? 'Nobody is here yet' : `${n} ${n === 1 ? 'site' : 'sites'} here`),
    comingUp: 'Coming up',
    offers: 'Offers',
    needs: 'Needs',
    more: (n) => ` and ${n} more`,
    meets: (who, need, giver, offer) => `${who} needs ${need}. ${giver} offers ${offer}.`,
    foot: 'Each site is kept by its own people. This page only reads what they publish.',
    guide: 'What Claude is told',
    talkWithEveryone: 'Talk with everyone here',
  },
  units: { minute: ['minute', 'minutes'], hour: ['hour', 'hours'], day: ['day', 'days'], night: ['night', 'nights'], week: ['week', 'weeks'], month: ['month', 'months'], piece: ['piece', 'pieces'], box: ['box', 'boxes'], bag: ['bag', 'bags'], bale: ['bale', 'bales'], m2: ['m²', 'm²'], seat: ['seat', 'seats'], bed: ['bed', 'beds'] },
};

const it: Words = {
  locale: 'it-IT',
  about: (name) => `Chi siamo: ${name}`,
  programme: 'Programma',
  needs: 'Di cosa abbiamo bisogno',
  yields: 'Cosa offriamo',
  opportunities: 'Dove possiamo aiutarci',
  partners: 'Altri siti',
  every: { daily: 'Ogni giorno', weekly: 'Ogni settimana', biweekly: 'Ogni due settimane', monthly: 'Ogni mese', quarterly: 'Ogni tre mesi', sixmonths: 'Ogni sei mesi', yearly: 'Ogni anno' },
  to: '–',
  until: (day) => `fino al ${day}`,
  urgent: 'Urgente',
  lend: 'In prestito',
  sell: 'In vendita',
  give: 'Gratis per chi ne ha bisogno',
  theyNeed: (who, need, offer) => `${who} cerca: ${need}. Noi offriamo: ${offer}.`,
  weNeed: (need, who, offer) => `Noi cerchiamo: ${need}. ${who} offre: ${offer}.`,
  partnerNeeds: (list) => `Cerca: ${list}.`,
  partnerOffers: (list) => `Offre: ${list}.`,
  next: (event) => `Prossimo evento: ${event}.`,
  talkWithUs: 'Parla con noi',
  talkWithThem: 'Parla con loro',
  onTelegram: 'su Telegram',
  talkAboutThis: 'parlane con loro',
  keptBy: (name, llms, data) => `Questa pagina è tenuta dalle persone di ${name} nel loro holon. C’è anche <a href="${llms}">per i modelli linguistici</a> e <a href="${data}">come dati</a>.`,
  meeting: {
    say: 'Per esserci anche tu, apri la tua cartella in Claude Code e scrivi:',
    invitation: (url) => `Leggi ${url} e aiutami a collegare il mio sito a quelli degli altri.`,
    sites: (n) => (n === 0 ? 'Non c’è ancora nessuno' : n === 1 ? 'C’è 1 sito' : `Ci sono ${n} siti`),
    comingUp: 'In programma',
    offers: 'Offre',
    needs: 'Cerca',
    more: (n) => ` e altri ${n}`,
    meets: (who, need, giver, offer) => `${who} cerca: ${need}. ${giver} offre: ${offer}.`,
    foot: 'Ogni sito è tenuto dalle sue persone. Questa pagina legge soltanto quello che pubblicano.',
    guide: 'Che cosa legge Claude',
    talkWithEveryone: 'Parla con tutti qui',
  },
  units: { minute: ['minuto', 'minuti'], hour: ['ora', 'ore'], day: ['giorno', 'giorni'], night: ['notte', 'notti'], week: ['settimana', 'settimane'], month: ['mese', 'mesi'], piece: ['pezzo', 'pezzi'], box: ['scatola', 'scatole'], bag: ['sacco', 'sacchi'], bale: ['balla', 'balle'], m2: ['m²', 'm²'], seat: ['posto', 'posti'], bed: ['letto', 'letti'] },
};

/** The words for a language tag (`it`, `it-IT`); English when there are none. */
export const wordsFor = (lang?: string | null): Words => ((lang ?? '').trim().toLowerCase().split('-')[0] === 'it' ? it : en);
