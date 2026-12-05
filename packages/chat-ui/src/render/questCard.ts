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

const STATUS_ICONS: Record<string, string> = {
  ongoing: '🔄',
  completed: '✅',
  scheduled: '📅',
  stopped: '🛑',
};

const TYPE_ICONS: Record<string, string> = {
  task: '📋',
  quest: '⚔️',
  event: '📅',
  offer: '🎁',
  request: '🙏',
  todo: '✔️',
  mission: '🎯',
  hologram: '👻',
  recurring: '🔄',
};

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

/** The card's HTML element (no page around it; see `cardPage`). */
export function questCardElement(
  quest: Quest,
  opts: QuestCardOptions = {}
): string {
  const language = opts.language || 'en';
  const formatDate = (timestamp: unknown): string => {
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
      hour: '2-digit',
      minute: '2-digit',
    });
  };
  const type = String(quest.type || 'task');
  const status = String(quest.status || 'ongoing');
  const statusIcon = STATUS_ICONS[status] || '❓';
  const typeIcon = TYPE_ICONS[type] || '📝';
  const image = opts.imageDataUrl || null;

  let infoRows = `
      <div class="quest-header">
        <span class="quest-type">${typeIcon} ${html(type.charAt(0).toUpperCase() + type.slice(1))}</span>
        <span class="quest-initiator-name">by ${html(displayName(quest.initiator))}</span>
        <span class="quest-status">${statusIcon} ${html(status)}</span>
      </div>
    `;

  infoRows += image
    ? `
        <div class="quest-content-with-image">
          <div class="quest-info-side">
            <div class="quest-title">${html(quest.title)}</div>
      `
    : `
        <div class="quest-title">${html(quest.title)}</div>
      `;

  if (quest.description) {
    const d = String(quest.description);
    infoRows += `
        <div class="quest-section">
          <div class="section-label">📝</div>
          <div class="section-content">${html(d.length > 100 ? d.substring(0, 100) + '...' : d)}</div>
        </div>
      `;
  }

  const participants: unknown[] = Array.isArray(quest.participants)
    ? quest.participants
    : [];
  if (participants.length > 0) {
    const badges = participants
      .slice(0, MAX_PEOPLE)
      .map(u => {
        const id = (u as { id?: string })?.id;
        const hours = id != null ? quest.timeTracking?.[id] : undefined;
        return typeof hours === 'number' && hours > 0
          ? `<span class="participant-name">${html(displayName(u))} (${hours.toFixed(2)}h)</span>`
          : `<span class="participant-name">${html(displayName(u))}</span>`;
      })
      .join(' ');
    const extra =
      participants.length > MAX_PEOPLE
        ? ` +${participants.length - MAX_PEOPLE} more`
        : '';
    infoRows += `
        <div class="quest-section">
          <div class="section-label">🙋‍♂</div>
          <div class="section-content participants">${badges}${extra}</div>
        </div>
      `;
  }

  const appreciation: unknown[] = Array.isArray(quest.appreciation)
    ? quest.appreciation
    : [];
  if (appreciation.length > 0) {
    const badges = appreciation
      .slice(0, MAX_PEOPLE)
      .map(u => `<span class="participant-name">${html(displayName(u))}</span>`)
      .join(' ');
    const extra =
      appreciation.length > MAX_PEOPLE
        ? ` +${appreciation.length - MAX_PEOPLE} more`
        : '';
    infoRows += `
        <div class="quest-section">
          <div class="section-label">👍</div>
          <div class="section-content">${badges}${extra}</div>
        </div>
      `;
  }

  const deps = (opts.dependencyTitles ?? []).filter(Boolean);
  if (deps.length) {
    infoRows += `
            <div class="quest-section">
              <div class="section-label">🔗</div>
              <div class="section-content">${html(deps.join(', '))}</div>
            </div>
          `;
  }

  if (quest.when) {
    infoRows += `
        <div class="quest-section">
          <div class="section-label">📅</div>
          <div class="section-content">${html(formatDate(quest.when))}</div>
        </div>
      `;
  }

  if (image) {
    infoRows += `
          </div>
          <div class="quest-image-side">
            <img src="${html(image)}" alt="Quest image" class="quest-side-image" />
          </div>
        </div>
      `;
  }

  let classes = `quest-card-container ${html(status)}`;
  if (participants.length > 0) classes += ' has-participants';
  const isHologram = type === 'hologram' || Boolean(opts.isHologram);
  if (isHologram) classes += ' hologram';

  const source = opts.hologramSource?.trim() ?? '';
  const hologramBadge =
    isHologram &&
    source &&
    !source.startsWith('Holon ') &&
    source !== 'Unknown Holon' &&
    source !== 'External Holon'
      ? `<div class="hologram-badge">📡 ${html(source)}</div>`
      : '';

  return `
      <div class="${classes}">
        <div class="quest-card">
          ${infoRows}
          <div class="quest-footer">
            <div class="quest-id">ID: #${html(quest.id)}</div>
            <div class="quest-date">Created: ${html(formatDate(quest.created || quest.date))}</div>
          </div>
          ${hologramBadge}
        </div>
      </div>
    `;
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
