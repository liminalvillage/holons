// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Rendered boards for chats: the WhatsApp/Signal counterpart of the
 * Telegram bot's boards (task wall, calendar, roles), drawn in the same
 * visual language as every other chat image (render/kit.ts): a rounded
 * panel on a canvas, a coloured top strip, kicker + title + count pill,
 * rows with a tick/avatar/icon lead. Rows come from `@holons/core/sandbox`
 * (taskBoard, calendarBoard, rolesBoard); this module only draws them, as
 * SVG rasterised to PNG with resvg — a small native module instead of a
 * headless Chromium in the bot image.
 *
 * Fonts: resvg uses the system's fonts (the bot images install DejaVu);
 * CHAT_RENDER_FONT may point at a .ttf/.otf to use instead.
 */
import type { EventRow, RoleRow, TaskRow } from '@holons/core/sandbox';
import { imageText, type ImageText } from './i18n.js';
import { ICONS, PALETTES, avatarHue, initials, type Palette } from './kit.js';

export const BOARD_WIDTH = 760;
const CANVAS = 22;
const PANEL_X = CANVAS;
const PANEL_W = BOARD_WIDTH - 2 * CANVAS;
const PAD = 26;
const HEAD = 116;
const ROW = 72;
const FOOT = 44;
const FONT = "'Inter', 'DejaVu Sans', 'Helvetica Neue', Arial, sans-serif";

export interface BoardRenderOptions {
  /** The holon's language for the board's words (default English). */
  language?: string;
  theme?: 'dark' | 'light';
}

/** Escape text for SVG. */
export function xml(s: string): string {
  // Characters XML 1.0 cannot carry (C0 controls other than tab/newline/CR).
  const clean = [...String(s)]
    .filter(c => {
      const n = c.charCodeAt(0);
      return n >= 32 || n === 9 || n === 10 || n === 13;
    })
    .join('');
  return clean
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Cut text to a number of characters, with an ellipsis. */
export function fit(s: string, max: number): string {
  const chars = [
    ...String(s ?? '')
      .replace(/\s+/g, ' ')
      .trim(),
  ];
  return chars.length > max
    ? chars.slice(0, max - 1).join('') + '…'
    : chars.join('');
}

type Lead =
  | { kind: 'tick'; color: string }
  | { kind: 'avatar'; name: string }
  | { kind: 'icon'; name: string; color: string };

interface Line {
  main: string;
  sub?: string;
  badge?: string;
  badgeTone?: 'open' | 'active' | 'info' | 'done';
  lead: Lead;
}

/** A line icon at (x, y), `size` px. */
function svgIcon(
  name: string,
  x: number,
  y: number,
  size: number,
  color: string
): string {
  const s = size / 24;
  return (
    `<g transform="translate(${x} ${y}) scale(${s})" fill="none" stroke="${color}" ` +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] ?? ''}</g>`
  );
}

function leadSvg(lead: Lead, cx: number, cy: number, p: Palette): string {
  if (lead.kind === 'tick')
    return `<circle cx="${cx}" cy="${cy}" r="13" fill="none" stroke="${lead.color}" stroke-width="2.5"/>`;
  if (lead.kind === 'avatar') {
    const hue = avatarHue(lead.name);
    return (
      `<circle cx="${cx}" cy="${cy}" r="20" fill="hsl(${hue}, 65%, 52%)"/>` +
      `<text x="${cx}" y="${cy + 5}" font-size="14" font-weight="bold" fill="#ffffff" text-anchor="middle">${xml(initials(lead.name))}</text>`
    );
  }
  return (
    `<rect x="${cx - 20}" y="${cy - 20}" width="40" height="40" rx="12" fill="${p.raised}"/>` +
    svgIcon(lead.name, cx - 10, cy - 10, 20, lead.color)
  );
}

function toneColors(
  tone: Line['badgeTone'],
  p: Palette
): { bg: string; ink: string } {
  switch (tone) {
    case 'open':
      return { bg: 'rgba(245,158,11,0.15)', ink: p.openInk };
    case 'info':
      return { bg: 'rgba(59,130,246,0.15)', ink: p.infoInk };
    case 'done':
      return { bg: 'rgba(34,197,94,0.15)', ink: p.doneInk };
    default:
      return { bg: 'rgba(99,102,241,0.16)', ink: p.ink2 };
  }
}

function frame(
  o: {
    kicker: string;
    kickerIcon: string;
    title: string;
    count: string;
    accent: string;
    lines: Line[];
    more: number;
    empty: string;
  },
  p: Palette,
  t: ImageText
): string {
  const rowsH = o.lines.length ? o.lines.length * ROW : 90;
  const panelH = HEAD + rowsH + (o.more > 0 ? FOOT : 12);
  const height = panelH + 2 * CANVAS;
  const left = PANEL_X + PAD;
  const right = PANEL_X + PANEL_W - PAD;

  const countW = 24 + o.count.length * 8;
  const head =
    svgIcon(o.kickerIcon, left, CANVAS + 26, 15, p.muted) +
    `<text x="${left + 22}" y="${CANVAS + 38}" font-size="13" font-weight="bold" letter-spacing="0.5" fill="${p.muted}">${xml(fit(o.kicker.toUpperCase(), 48))}</text>` +
    `<text x="${left}" y="${CANVAS + 78}" font-size="28" font-weight="bold" fill="${p.ink}">${xml(fit(o.title, 36))}</text>` +
    `<rect x="${right - countW}" y="${CANVAS + 54}" width="${countW}" height="30" rx="15" fill="${o.accent}" fill-opacity="0.16"/>` +
    `<circle cx="${right - countW + 14}" cy="${CANVAS + 69}" r="4" fill="${o.accent}"/>` +
    `<text x="${right - countW + 24}" y="${CANVAS + 74}" font-size="13" font-weight="bold" fill="${p.ink2}">${xml(o.count)}</text>`;

  const rows = o.lines
    .map((l, i) => {
      const y = CANVAS + HEAD + i * ROW;
      const cy = y + ROW / 2;
      const tx = left + 56;
      let badge = '';
      let mainChars = 46;
      if (l.badge) {
        const text = fit(l.badge, 22);
        const w = 22 + [...text].length * 7.4;
        const c = toneColors(l.badgeTone, p);
        badge =
          `<rect x="${right - w}" y="${cy - 14}" width="${w}" height="28" rx="14" fill="${c.bg}"/>` +
          `<text x="${right - w / 2}" y="${cy + 5}" font-size="13" font-weight="bold" fill="${c.ink}" text-anchor="middle">${xml(text)}</text>`;
        mainChars = Math.max(20, Math.floor((right - w - tx - 16) / 10));
      }
      return (
        `<line x1="${left - 8}" y1="${y}" x2="${right + 8}" y2="${y}" stroke="${p.line}"/>` +
        leadSvg(l.lead, left + 20, cy, p) +
        `<text x="${tx}" y="${l.sub ? cy - 3 : cy + 6}" font-size="17" font-weight="bold" fill="${p.ink}">${xml(fit(l.main, mainChars))}</text>` +
        (l.sub
          ? `<text x="${tx}" y="${cy + 19}" font-size="14" fill="${p.muted}">${xml(fit(l.sub, mainChars + 12))}</text>`
          : '') +
        badge
      );
    })
    .join('');

  const empty = o.lines.length
    ? ''
    : `<text x="${BOARD_WIDTH / 2}" y="${CANVAS + HEAD + 48}" font-size="16" fill="${p.muted}" text-anchor="middle">${xml(o.empty)}</text>`;

  const footer =
    o.more > 0
      ? `<line x1="${PANEL_X}" y1="${CANVAS + HEAD + rowsH}" x2="${PANEL_X + PANEL_W}" y2="${CANVAS + HEAD + rowsH}" stroke="${p.line}"/>` +
        `<text x="${left}" y="${CANVAS + HEAD + rowsH + 28}" font-size="14" font-weight="bold" fill="${p.muted}">${xml(t('more', { n: o.more }))}</text>`
      : '';

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${BOARD_WIDTH}" height="${height}" viewBox="0 0 ${BOARD_WIDTH} ${height}" font-family="${FONT}">` +
    `<defs><clipPath id="panel"><rect x="${PANEL_X}" y="${CANVAS}" width="${PANEL_W}" height="${panelH}" rx="22"/></clipPath></defs>` +
    `<rect width="100%" height="100%" fill="${p.canvas}"/>` +
    `<rect x="${PANEL_X}" y="${CANVAS}" width="${PANEL_W}" height="${panelH}" rx="22" fill="${p.surface}" stroke="${p.line}"/>` +
    `<rect x="${PANEL_X}" y="${CANVAS}" width="${PANEL_W}" height="4" fill="${o.accent}" clip-path="url(#panel)"/>` +
    head +
    rows +
    empty +
    footer +
    '</svg>'
  );
}

/** Format a naive local ISO (`2026-11-30T18:00`) as `Mon 30 Nov · 18:00`. */
export function formatWhen(iso: string, locale = 'en-GB'): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(iso ?? '');
  if (!m) return iso ?? '';
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const day = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(d);
  return m[4] ? `${day} · ${m[4]}:${m[5]}` : day;
}

/** The date locale for a language (English keeps day-first `en-GB`). */
function dateLocale(language?: string): string {
  const l = String(language ?? 'en').toLowerCase();
  return !l || l === 'en' ? 'en-GB' : l;
}

function setup(opts: BoardRenderOptions) {
  return {
    p: PALETTES[opts.theme === 'light' ? 'light' : 'dark'],
    t: imageText(opts.language),
    locale: dateLocale(opts.language),
  };
}

export function taskBoardSvg(
  holonName: string,
  board: { rows: TaskRow[]; more: number },
  opts: BoardRenderOptions = {}
): string {
  const { p, t, locale } = setup(opts);
  return frame(
    {
      kicker: holonName,
      kickerIcon: 'task',
      title: t('tasks'),
      count: t('n_open', { n: board.rows.length + board.more }),
      accent: p.open,
      lines: board.rows.map(r => {
        const taken = r.people.length > 0;
        return {
          main: r.title,
          sub: [
            taken ? r.people.join(', ') : t('nobody_yet'),
            r.due ? t('due', { date: formatWhen(r.due, locale) }) : '',
          ]
            .filter(Boolean)
            .join(' · '),
          badge: taken ? t('in_progress') : t('open'),
          badgeTone: taken ? 'active' : 'open',
          lead:
            r.kind === 'event'
              ? { kind: 'icon', name: 'calendar', color: p.infoInk }
              : { kind: 'tick', color: taken ? p.accent : p.open },
        } satisfies Line;
      }),
      more: board.more,
      empty: t('no_open_tasks'),
    },
    p,
    t
  );
}

export function calendarSvg(
  holonName: string,
  days: number,
  board: { rows: EventRow[]; more: number },
  opts: BoardRenderOptions = {}
): string {
  const { p, t, locale } = setup(opts);
  return frame(
    {
      kicker: holonName,
      kickerIcon: 'calendar',
      title: t('calendar'),
      count: t('next_days', { n: days }),
      accent: p.info,
      lines: board.rows.map(
        r =>
          ({
            main: r.title,
            sub:
              [r.location, r.people ? t('n_going', { n: r.people }) : '']
                .filter(Boolean)
                .join(' · ') || undefined,
            badge: formatWhen(r.when, locale),
            badgeTone: 'info',
            lead: { kind: 'icon', name: 'calendar', color: p.infoInk },
          }) satisfies Line
      ),
      more: board.more,
      empty: t('nothing_planned'),
    },
    p,
    t
  );
}

export function rolesSvg(
  holonName: string,
  board: { rows: RoleRow[]; more: number },
  opts: BoardRenderOptions = {}
): string {
  const { p, t } = setup(opts);
  return frame(
    {
      kicker: holonName,
      kickerIcon: 'role',
      title: t('roles'),
      count: t('n_roles', { n: board.rows.length + board.more }),
      accent: p.accent,
      lines: board.rows.map(
        r =>
          ({
            main: r.title,
            sub: r.holders.length ? r.holders.join(', ') : t('nobody_holds'),
            lead: r.holders.length
              ? { kind: 'avatar', name: r.holders[0] }
              : { kind: 'icon', name: 'role', color: p.muted },
          }) satisfies Line
      ),
      more: board.more,
      empty: t('no_roles_yet'),
    },
    p,
    t
  );
}

/** Rasterise SVG to PNG with resvg (loaded on first use), at 2x. */
export async function svgToPng(
  svg: string,
  fontFile = process.env.CHAT_RENDER_FONT?.trim()
): Promise<Uint8Array> {
  const { Resvg } = await import('@resvg/resvg-js');
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: BOARD_WIDTH * 2 },
    font: {
      loadSystemFonts: true,
      defaultFontFamily: 'DejaVu Sans',
      ...(fontFile ? { fontFiles: [fontFile] } : {}),
    },
  });
  return new Uint8Array(resvg.render().asPng());
}
