// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Rendered boards for chats: the WhatsApp/Signal counterpart of the
 * Telegram bot's puppeteer screenshots (task wall, calendar, roles). Rows
 * come from `@holons/core/sandbox` (taskBoard, calendarBoard, rolesBoard);
 * this module only draws them, as SVG rasterised to PNG with resvg — a
 * small native module instead of a headless Chromium in the bot image.
 *
 * Fonts: resvg uses the system's fonts (the bot images install DejaVu);
 * CHAT_RENDER_FONT may point at a .ttf/.otf to use instead.
 */
import type { EventRow, RoleRow, TaskRow } from '@holons/core/sandbox';

export const BOARD_WIDTH = 760;
const PAD = 28;
const ROW = 58;
const HEAD = 96;
const FOOT = 40;
const FONT = "'DejaVu Sans', 'Helvetica Neue', Arial, sans-serif";

export interface BoardTheme {
  bg: string;
  card: string;
  ink: string;
  muted: string;
  accent: string;
  line: string;
}

export const DEFAULT_THEME: BoardTheme = {
  bg: '#f4f1ea',
  card: '#ffffff',
  ink: '#1f2a24',
  muted: '#6b766f',
  accent: '#2f7d5b',
  line: '#e4dfd3',
};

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

interface Line {
  main: string;
  sub?: string;
  badge?: string;
}

function frame(
  title: string,
  subtitle: string,
  lines: Line[],
  more: number,
  empty: string,
  theme: BoardTheme
): string {
  const body = lines.length ? lines : [{ main: empty }];
  const height = HEAD + body.length * ROW + (more > 0 ? FOOT : 0) + PAD;
  const rows = body
    .map((l, i) => {
      const y = HEAD + i * ROW;
      const badge = l.badge
        ? `<rect x="${BOARD_WIDTH - PAD - 150}" y="${y + 16}" width="150" height="26" rx="13" fill="${theme.bg}"/>` +
          `<text x="${BOARD_WIDTH - PAD - 75}" y="${y + 34}" font-size="13" fill="${theme.accent}" text-anchor="middle">${xml(fit(l.badge, 20))}</text>`
        : '';
      const mainWidth = l.badge ? 40 : 58;
      return (
        (i > 0
          ? `<line x1="${PAD}" y1="${y}" x2="${BOARD_WIDTH - PAD}" y2="${y}" stroke="${theme.line}"/>`
          : '') +
        `<circle cx="${PAD + 8}" cy="${y + (l.sub ? 22 : 29)}" r="5" fill="${lines.length ? theme.accent : theme.line}"/>` +
        `<text x="${PAD + 24}" y="${y + (l.sub ? 27 : 34)}" font-size="18" fill="${theme.ink}">${xml(fit(l.main, mainWidth))}</text>` +
        (l.sub
          ? `<text x="${PAD + 24}" y="${y + 47}" font-size="13" fill="${theme.muted}">${xml(fit(l.sub, 80))}</text>`
          : '') +
        badge
      );
    })
    .join('');
  const footer =
    more > 0
      ? `<text x="${PAD}" y="${HEAD + body.length * ROW + 28}" font-size="14" fill="${theme.muted}">+ ${more} more</text>`
      : '';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${BOARD_WIDTH}" height="${height}" viewBox="0 0 ${BOARD_WIDTH} ${height}" font-family="${FONT}">` +
    `<rect width="100%" height="100%" fill="${theme.bg}"/>` +
    `<rect x="12" y="12" width="${BOARD_WIDTH - 24}" height="${height - 24}" rx="18" fill="${theme.card}"/>` +
    `<text x="${PAD}" y="52" font-size="26" font-weight="bold" fill="${theme.ink}">${xml(fit(title, 44))}</text>` +
    `<text x="${PAD}" y="76" font-size="14" fill="${theme.muted}">${xml(fit(subtitle, 80))}</text>` +
    rows +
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

export function taskBoardSvg(
  holonName: string,
  board: { rows: TaskRow[]; more: number },
  theme = DEFAULT_THEME
): string {
  return frame(
    'Tasks',
    `${holonName} · ${board.rows.length + board.more} open`,
    board.rows.map(r => ({
      main: r.title,
      sub: [
        r.people.length ? r.people.join(', ') : 'nobody yet',
        r.due ? `due ${formatWhen(r.due)}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
      badge: r.status,
    })),
    board.more,
    'No open tasks.',
    theme
  );
}

export function calendarSvg(
  holonName: string,
  days: number,
  board: { rows: EventRow[]; more: number },
  theme = DEFAULT_THEME
): string {
  return frame(
    'Calendar',
    `${holonName} · next ${days} days`,
    board.rows.map(r => ({
      main: r.title,
      sub:
        [r.location, r.people ? `${r.people} going` : '']
          .filter(Boolean)
          .join(' · ') || undefined,
      badge: formatWhen(r.when),
    })),
    board.more,
    'Nothing planned.',
    theme
  );
}

export function rolesSvg(
  holonName: string,
  board: { rows: RoleRow[]; more: number },
  theme = DEFAULT_THEME
): string {
  return frame(
    'Roles',
    `${holonName} · ${board.rows.length + board.more} roles`,
    board.rows.map(r => ({
      main: r.title,
      sub: r.holders.length ? r.holders.join(', ') : 'open — nobody holds it',
    })),
    board.more,
    'No roles yet.',
    theme
  );
}

/** Rasterise SVG to PNG with resvg (loaded on first use). */
export async function svgToPng(
  svg: string,
  fontFile = process.env.CHAT_RENDER_FONT?.trim()
): Promise<Uint8Array> {
  const { Resvg } = await import('@resvg/resvg-js');
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: BOARD_WIDTH },
    font: {
      loadSystemFonts: true,
      defaultFontFamily: 'DejaVu Sans',
      ...(fontFile ? { fontFiles: [fontFile] } : {}),
    },
  });
  return new Uint8Array(resvg.render().asPng());
}
