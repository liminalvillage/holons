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

/** Escape text for HTML. */
export function html(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Line icons (24×24, stroked), inline so no emoji font is needed. */
const ICONS: Record<string, string> = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  calendar:
    '<rect x="3" y="4" width="18" height="18" rx="3"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  task: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  quest:
    '<path d="M12 2 15 8.5 22 9.3l-5 4.9 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5-4.9 7-.8z"/>',
  offer:
    '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5"/>',
  request:
    '<path d="M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.4l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15"/>',
  mission:
    '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  recurring:
    '<path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  hologram:
    '<circle cx="12" cy="12" r="2"/><path d="M16.2 7.8a6 6 0 0 1 0 8.5M7.8 16.2a6 6 0 0 1 0-8.5M19.1 4.9a10 10 0 0 1 0 14.2M4.9 19.1a10 10 0 0 1 0-14.2"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  heart:
    '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7z"/>',
  users:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
  stop: '<circle cx="12" cy="12" r="9"/><path d="M9 9h6v6H9z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
};

function icon(name: string, cls = 'qc-ico'): string {
  return (
    `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    (ICONS[name] ?? ICONS.task) +
    '</svg>'
  );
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
  hasPeople: boolean
): { label: string; tone: 'done' | 'open' | 'active' | 'info' | 'stop' } {
  switch (status) {
    case 'completed':
      return { label: 'Done', tone: 'done' };
    case 'scheduled':
      return { label: 'Scheduled', tone: 'info' };
    case 'stopped':
      return { label: 'Stopped', tone: 'stop' };
    case 'ongoing':
      return hasPeople
        ? { label: 'In progress', tone: 'active' }
        : { label: 'Open', tone: 'open' };
    default:
      return {
        label: status.charAt(0).toUpperCase() + status.slice(1),
        tone: 'open',
      };
  }
}

/** Avatar colours, picked by name so a person keeps theirs on every card. */
const AVATAR_HUES = [262, 199, 340, 28, 160, 220, 300, 12];

function avatar(name: string): string {
  const letters =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(w => [...w][0]?.toUpperCase() ?? '')
      .join('') || '?';
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const hue = AVATAR_HUES[h % AVATAR_HUES.length];
  return `<span class="qc-avatar" style="--hue:${hue}">${html(letters)}</span>`;
}

/**
 * The card's own styles. Colours come from the theme's `--qc-*` tokens
 * (theme-dark.css / theme-light.css), with dark fallbacks, so one markup
 * serves both themes.
 */
const CARD_CSS = `
.quest-card-container.qc{
  --surface:var(--qc-surface,#161f30);--raised:var(--qc-raised,#1e293b);
  --ink:var(--qc-ink,#f8fafc);--ink2:var(--qc-ink-2,#cbd5e1);
  --muted:var(--qc-muted,#8b98ad);--line:var(--qc-line,rgba(148,163,184,.16));
  --tone:#6366f1;--tone-bg:rgba(99,102,241,.14);--tone-ink:#a5b4fc;
  box-sizing:border-box;width:600px;max-width:none;margin:0;padding:22px;
  background:var(--qc-canvas,#0b1220);border:0;border-radius:0;
  box-shadow:none;opacity:1;overflow:visible;
  font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'DejaVu Sans',sans-serif;
  -webkit-font-smoothing:antialiased;color:var(--ink);
}
.qc *,.qc *::before,.qc *::after{box-sizing:border-box}
.qc.tone-done{--tone:#16a34a;--tone-bg:rgba(34,197,94,.15);--tone-ink:var(--qc-done-ink,#4ade80)}
.qc.tone-open{--tone:#f59e0b;--tone-bg:rgba(245,158,11,.15);--tone-ink:var(--qc-open-ink,#fbbf24)}
.qc.tone-active{--tone:#6366f1;--tone-bg:rgba(99,102,241,.16);--tone-ink:var(--qc-active-ink,#a5b4fc)}
.qc.tone-info{--tone:#3b82f6;--tone-bg:rgba(59,130,246,.15);--tone-ink:var(--qc-info-ink,#93c5fd)}
.qc.tone-stop{--tone:#ef4444;--tone-bg:rgba(239,68,68,.15);--tone-ink:var(--qc-stop-ink,#fca5a5)}
.qc-card{position:relative;overflow:hidden;background:var(--surface);
  border:1px solid var(--line);border-radius:22px;
  box-shadow:0 1px 0 rgba(255,255,255,.04) inset,0 18px 40px -18px rgba(0,0,0,.55)}
.qc-card::before{content:"";position:absolute;inset:0 0 auto 0;height:4px;background:var(--tone)}
.qc.tone-done .qc-card::before{display:none}
.qc.hologram .qc-card{border-color:rgba(56,189,248,.45);
  box-shadow:0 0 0 3px rgba(56,189,248,.12),0 18px 40px -18px rgba(0,0,0,.55)}
.qc-ico{width:16px;height:16px;flex:none}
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
.qc-check{flex:none;display:grid;place-items:center;width:28px;height:28px;margin-top:2px;
  border-radius:50%;border:2.5px solid var(--tone);color:transparent}
.qc.tone-done .qc-check{background:#22c55e;border-color:#22c55e;color:#fff}
.qc-check .qc-ico{width:16px;height:16px;stroke-width:3.2}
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
.qc-person{display:inline-flex;align-items:center;gap:8px;padding:3px 12px 3px 3px;
  border-radius:999px;background:var(--raised);font-size:14px;font-weight:600;color:var(--ink)}
.qc-person em{font-style:normal;font-weight:600;color:var(--muted);font-size:12px}
.qc-avatar{display:grid;place-items:center;width:28px;height:28px;border-radius:50%;
  font-size:12px;font-weight:800;color:#fff;
  background:linear-gradient(135deg,hsl(var(--hue) 70% 58%),hsl(calc(var(--hue) + 30) 70% 46%))}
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
    participants.length > 0
  );
  const done = tone === 'done';
  const image = opts.imageDataUrl || null;
  const isHologram = type === 'hologram' || Boolean(opts.isHologram);

  // ── Header: a green "Done" banner once completed, else type + status.
  const typeLabel = type.charAt(0).toUpperCase() + type.slice(1);
  const typeChip = `<span class="qc-type">${icon(TYPE_ICON[type] ?? 'task')}${html(typeLabel)}</span>`;
  const completedOn = formatDate(quest.completed_at, false);
  const header = done
    ? `<div class="qc-banner"><span class="qc-badge">${icon('check')}</span>` +
      `<strong>Done</strong>` +
      (completedOn
        ? `<span class="on">Completed ${html(completedOn)}</span>`
        : '') +
      `</div>` +
      `<div class="qc-head">${typeChip}</div>`
    : `<div class="qc-head">${typeChip}` +
      `<span class="qc-status"><span class="dot"></span>${html(statusLabel)}</span></div>`;

  // ── Body.
  let body =
    `<div class="qc-title-row"><span class="qc-check">${icon('check')}</span>` +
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
        const h =
          typeof hours === 'number' && hours > 0
            ? ` <em>${html(+hours.toFixed(2))}h</em>`
            : '';
        return `<span class="qc-person">${avatar(name)}${html(name)}${h}</span>`;
      })
      .join('');
    const extra =
      participants.length > MAX_PEOPLE
        ? `<span class="qc-more">+${participants.length - MAX_PEOPLE} more</span>`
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
    ? `<span class="by">${avatar(displayName(quest.initiator))}by <b>${html(displayName(quest.initiator))}</b></span>`
    : '';
  const created = formatDate(quest.created || quest.date, false);
  const footer =
    `<div class="qc-foot">${initiator}${fromChip}` +
    `<span class="meta"><span class="id">#${html(quest.id)}</span>` +
    (created ? ` · created ${html(created)}` : '') +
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
    `<div class="${classes}"><style>${CARD_CSS}</style>` +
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
