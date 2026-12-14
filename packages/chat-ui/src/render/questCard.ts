// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The quest card: one task/event as the HTML page every chat bot screenshots
 * into an image. The Telegram bot (UI.getQuestImage) and the WhatsApp/Signal
 * bots (screenshot.ts) render this same markup with the same theme CSS, so a
 * task looks the same on every chat surface.
 *
 * Pure: the caller resolves what needs I/O first (the picture as a data URL,
 * dependency titles, the hologram's source name).
 */
import { readFileSync } from 'node:fs';
import { userName } from '@holons/core/identity';
import { imageText, type ImageKey, type ImageText } from './i18n.js';
import {
  BASE_CSS,
  avatar,
  html,
  icon,
  personChip,
  tick,
  type Tone,
} from './kit.js';

export { html };

/** The element the screenshot is taken of. */
export const QUEST_CARD_SELECTOR = '.quest-card-container';

export type CardTheme = 'light' | 'dark';

const themeCache = new Map<CardTheme, string>();

/** The theme stylesheet (shared with the Telegram bot's other images). */
export function themeCss(theme: CardTheme = 'dark'): string {
  const name = theme === 'light' ? 'light' : 'dark';
  let css = themeCache.get(name);
  if (css == null) {
    css = readFileSync(
      new URL(`../../themes/theme-${name}.css`, import.meta.url),
      'utf8'
    );
    themeCache.set(name, css);
  }
  return css;
}

/** A person as the cards name them: first name + last initial. */
export function displayName(user: unknown): string {
  return user
    ? userName(user as Parameters<typeof userName>[0], {
        lastName: 'initial',
        idFallback: false,
        unknown: 'Unknown User',
      })
    : 'Unknown';
}

const TYPE_ICON: Record<string, string> = {
  task: 'task',
  todo: 'task',
  quest: 'quest',
  event: 'calendar',
  offer: 'offer',
  request: 'request',
  mission: 'mission',
  hologram: 'hologram',
  recurring: 'recurring',
};

/** What the status pill says, and which colour family it takes. */
function statusOf(
  status: string,
  hasPeople: boolean,
  t: ImageText
): { label: string; tone: Tone } {
  switch (status) {
    case 'completed':
      return { label: t('done'), tone: 'done' };
    case 'scheduled':
      return { label: t('scheduled'), tone: 'info' };
    case 'stopped':
      return { label: t('stopped'), tone: 'stop' };
    case 'ongoing':
      return hasPeople
        ? { label: t('in_progress'), tone: 'active' }
        : { label: t('open'), tone: 'open' };
    default:
      return {
        label: status.charAt(0).toUpperCase() + status.slice(1),
        tone: 'open',
      };
  }
}

const TYPE_KEYS = new Set([
  'task',
  'quest',
  'event',
  'offer',
  'request',
  'todo',
  'mission',
  'hologram',
  'recurring',
]);

/**
 * The card's own styles. Colours come from the theme's `--qc-*` tokens
 * (theme-dark.css / theme-light.css), with dark fallbacks, so one markup
 * serves both themes.
 */
const CARD_CSS = `
.quest-card-container.qc{width:600px}
.qc-card{position:relative;overflow:hidden;background:var(--surface);
  border:1px solid var(--line);border-radius:22px;
  box-shadow:0 1px 0 rgba(255,255,255,.04) inset,0 18px 40px -18px rgba(0,0,0,.55)}
.qc-card::before{content:"";position:absolute;inset:0 0 auto 0;height:4px;background:var(--tone)}
.qc.tone-done .qc-card::before{display:none}
.qc.hologram .qc-card{border-color:rgba(56,189,248,.45);
  box-shadow:0 0 0 3px rgba(56,189,248,.12),0 18px 40px -18px rgba(0,0,0,.55)}
.qc-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:20px 24px 0}
.qc-type{display:inline-flex;align-items:center;gap:7px;font-size:13px;font-weight:600;
  letter-spacing:.02em;text-transform:uppercase;color:var(--muted)}
.qc-status{display:inline-flex;align-items:center;gap:7px;padding:6px 12px;border-radius:999px;
  font-size:13px;font-weight:700;background:var(--tone-bg);color:var(--tone-ink)}
.qc-status .dot{width:8px;height:8px;border-radius:50%;background:var(--tone)}
.qc-banner{display:flex;align-items:center;gap:12px;margin:0;padding:16px 24px;
  background:linear-gradient(100deg,#16a34a,#22c55e);color:#fff}
.qc-banner .qc-badge{display:grid;place-items:center;width:34px;height:34px;border-radius:50%;
  background:rgba(255,255,255,.22)}
.qc-banner .qc-badge .qc-ico{width:20px;height:20px;stroke-width:3}
.qc-banner strong{font-size:19px;font-weight:800;letter-spacing:.01em}
.qc-banner .on{margin-left:auto;font-size:14px;font-weight:600;opacity:.95}
.qc-main{display:flex;gap:20px;padding:16px 24px 20px}
.qc-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:14px}
.qc-title-row{display:flex;align-items:flex-start;gap:12px}
.qc-title-row .hx-tick{margin-top:2px;border-color:var(--tone)}
.qc-title{margin:0;font-size:26px;line-height:1.2;font-weight:750;letter-spacing:-.015em;
  color:var(--ink);overflow-wrap:anywhere}
.qc.tone-done .qc-title{color:var(--muted);text-decoration:line-through;
  text-decoration-thickness:2px;text-decoration-color:rgba(34,197,94,.8)}
.qc-desc{margin:0;font-size:15px;line-height:1.5;color:var(--ink2);overflow-wrap:anywhere;
  display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.qc-chips{display:flex;flex-wrap:wrap;gap:8px}
.qc-chip{display:inline-flex;align-items:center;gap:7px;padding:7px 12px;border-radius:12px;
  background:var(--raised);color:var(--ink2);font-size:14px;font-weight:600;max-width:100%}
.qc-chip .qc-ico{color:var(--muted)}
.qc-chip.when .qc-ico{color:var(--tone-ink)}
.qc-chip .txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qc-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.qc-row>.qc-ico{color:var(--muted)}
.qc-more{font-size:13px;font-weight:600;color:var(--muted)}
.qc-thanks{font-size:14px;color:var(--ink2)}
.qc-row.thanks>.qc-ico{color:#f472b6}
.qc-media{flex:0 0 190px;align-self:stretch;min-height:190px;border-radius:16px;overflow:hidden;
  background:var(--raised)}
.qc-media img{display:block;width:100%;height:100%;object-fit:cover}
.qc.tone-done .qc-media img{filter:saturate(.35);opacity:.8}
.qc-foot{display:flex;align-items:center;gap:10px;padding:14px 24px;border-top:1px solid var(--line);
  font-size:13px;color:var(--muted)}
.qc-foot .by{display:inline-flex;align-items:center;gap:8px}
.qc-foot .by b{color:var(--ink2);font-weight:600}
.qc-foot .by .qc-avatar{width:22px;height:22px;font-size:10px}
.qc-foot .meta{margin-left:auto;white-space:nowrap}
.qc-foot .id{font-family:'SF Mono',ui-monospace,Menlo,'DejaVu Sans Mono',monospace}
.qc-from{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;
  background:rgba(56,189,248,.14);color:#38bdf8;font-weight:700;font-size:12px;max-width:200px}
.qc-from .txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qc-watermark{position:absolute;right:-26px;bottom:-34px;width:190px;height:190px;
  color:#22c55e;opacity:.08;pointer-events:none}
`;

export interface QuestCardOptions {
  /** Locale for dates (the holon's language). Default 'en'. */
  language?: string;
  /** The quest is shown away from its own holon. */
  isHologram?: boolean;
  /** The quest's picture, already fetched, as a data: (or http) URL. */
  imageDataUrl?: string | null;
  /** Titles of the quests it depends on. */
  dependencyTitles?: string[];
  /** The source holon's name, for a hologram's badge. */
  hologramSource?: string;
}

type Quest = Record<string, any>;

const MAX_PEOPLE = 5;
const MAX_DESCRIPTION = 180;

/** The card's HTML element (no page around it; see `cardPage`). */
export function questCardElement(
  quest: Quest,
  opts: QuestCardOptions = {}
): string {
  const language = opts.language || 'en';
  const t = imageText(language);
  const formatDate = (timestamp: unknown, withTime = true): string => {
    if (!timestamp) return '';
    // A bare day ("2026-12-06") is a whole day, not UTC midnight: show the
    // day only, read as a local date so no time zone shifts it.
    const day =
      typeof timestamp === 'string'
        ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(timestamp)
        : null;
    if (day)
      return new Date(+day[1], +day[2] - 1, +day[3]).toLocaleDateString(
        language,
        { month: 'short', day: 'numeric' }
      );
    const date = new Date(timestamp as string);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString(language, {
      month: 'short',
      day: 'numeric',
      ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
    });
  };

  const type = String(quest.type || 'task');
  const status = String(quest.status || 'ongoing');
  const participants: unknown[] = Array.isArray(quest.participants)
    ? quest.participants
    : [];
  const appreciation: unknown[] = Array.isArray(quest.appreciation)
    ? quest.appreciation
    : [];
  const { label: statusLabel, tone } = statusOf(
    status,
    participants.length > 0,
    t
  );
  const done = tone === 'done';
  const image = opts.imageDataUrl || null;
  const isHologram = type === 'hologram' || Boolean(opts.isHologram);

  // ── Header: a green "Done" banner once completed, else type + status.
  const typeLabel = TYPE_KEYS.has(type)
    ? t(`type_${type}` as ImageKey)
    : type.charAt(0).toUpperCase() + type.slice(1);
  const typeChip = `<span class="qc-type">${icon(TYPE_ICON[type] ?? 'task')}${html(typeLabel)}</span>`;
  const completedOn = formatDate(quest.completed_at, false);
  const header = done
    ? `<div class="qc-banner"><span class="qc-badge">${icon('check')}</span>` +
      `<strong>${html(t('done'))}</strong>` +
      (completedOn
        ? `<span class="on">${html(t('completed_on', { date: completedOn }))}</span>`
        : '') +
      `</div>` +
      `<div class="qc-head">${typeChip}</div>`
    : `<div class="qc-head">${typeChip}` +
      `<span class="qc-status"><span class="dot"></span>${html(statusLabel)}</span></div>`;

  // ── Body.
  let body =
    `<div class="qc-title-row">${tick(done)}` +
    `<h1 class="qc-title">${html(quest.title)}</h1></div>`;

  if (quest.description) {
    const d = String(quest.description).replace(/\s+/g, ' ').trim();
    body += `<p class="qc-desc">${html(d.length > MAX_DESCRIPTION ? d.slice(0, MAX_DESCRIPTION - 1) + '…' : d)}</p>`;
  }

  const chips: string[] = [];
  const when = formatDate(quest.when);
  if (when)
    chips.push(
      `<span class="qc-chip when">${icon('calendar')}<span class="txt">${html(when)}</span></span>`
    );
  const deps = (opts.dependencyTitles ?? []).filter(Boolean);
  if (deps.length)
    chips.push(
      `<span class="qc-chip">${icon('link')}<span class="txt">${html(deps.join(', '))}</span></span>`
    );
  if (chips.length) body += `<div class="qc-chips">${chips.join('')}</div>`;

  if (participants.length > 0) {
    const people = participants
      .slice(0, MAX_PEOPLE)
      .map(u => {
        const name = displayName(u);
        const id = (u as { id?: string })?.id;
        const hours = id != null ? quest.timeTracking?.[id] : undefined;
        return personChip(
          name,
          typeof hours === 'number' && hours > 0
            ? `${+hours.toFixed(2)}h`
            : undefined
        );
      })
      .join('');
    const extra =
      participants.length > MAX_PEOPLE
        ? `<span class="qc-more">${html(t('more', { n: participants.length - MAX_PEOPLE }))}</span>`
        : '';
    body += `<div class="qc-row people">${icon('users')}${people}${extra}</div>`;
  }

  if (appreciation.length > 0) {
    const names = appreciation.slice(0, MAX_PEOPLE).map(displayName);
    const extra =
      appreciation.length > MAX_PEOPLE
        ? ` +${appreciation.length - MAX_PEOPLE}`
        : '';
    body += `<div class="qc-row thanks">${icon('heart')}<span class="qc-thanks">${html(names.join(', ') + extra)}</span></div>`;
  }

  const media = image
    ? `<div class="qc-media"><img src="${html(image)}" alt="" /></div>`
    : '';

  // ── Footer: who started it, where it comes from, id and date.
  const source = opts.hologramSource?.trim() ?? '';
  const fromChip =
    isHologram &&
    source &&
    !source.startsWith('Holon ') &&
    source !== 'Unknown Holon' &&
    source !== 'External Holon'
      ? `<span class="qc-from">${icon('hologram')}<span class="txt">${html(source)}</span></span>`
      : '';
  const initiator = quest.initiator
    ? `<span class="by">${avatar(displayName(quest.initiator))}${html(t('by'))} <b>${html(displayName(quest.initiator))}</b></span>`
    : '';
  const created = formatDate(quest.created || quest.date, false);
  const footer =
    `<div class="qc-foot">${initiator}${fromChip}` +
    `<span class="meta"><span class="id">#${html(quest.id)}</span>` +
    (created ? ` · ${html(t('created_on', { date: created }))}` : '') +
    `</span></div>`;

  const classes = [
    'quest-card-container',
    'qc',
    html(status),
    `tone-${tone}`,
    participants.length > 0 ? 'has-participants' : '',
    isHologram ? 'hologram' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    `<div class="${classes}"><style>${BASE_CSS}${CARD_CSS}</style>` +
    `<article class="qc-card">${header}` +
    `<div class="qc-main"><div class="qc-body">${body}</div>${media}</div>` +
    footer +
    (done && !image ? icon('check', 'qc-watermark') : '') +
    `</article></div>`
  );
}

/**
 * A full page around a card element. Motion is switched off: the themes are
 * shared with the web UI, and a static screenshot needs no transitions.
 */
export function cardPage(element: string, theme: string): string {
  const killMotion = `
      *, *::before, *::after {
        animation: none !important;
        transition: none !important;
      }
    `;
  return (
    `<!DOCTYPE html>
      <html>
      <head>
      <meta charset="utf-8">
      <style>` +
    theme +
    killMotion +
    `</style>
      </head>
      <body>` +
    element +
    `</body>
      </html>`
  );
}
