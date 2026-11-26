// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// @holons/core/notifications — message templates (pure, English).

import type {
  DigestItem,
  NotificationEvent,
  RenderedMessage,
} from './types.js';

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(u?: string): string | undefined {
  return u && /^https?:\/\//i.test(u) ? u : undefined;
}

const FRAME = 'font-family:system-ui,sans-serif;max-width:560px';

function wrap(subject: string, lines: string[], url?: string): string {
  const body = lines.map((l) => `<p>${escapeHtml(l)}</p>`).join('');
  const link = url
    ? `<p><a href="${escapeHtml(url)}">Open in Holons</a></p>`
    : '';
  return `<div style="${FRAME}"><h2>${escapeHtml(subject)}</h2>${body}${link}</div>`;
}

function formatDue(due?: string): string | undefined {
  if (!due) return undefined;
  const t = Date.parse(due);
  if (Number.isNaN(t)) return undefined;
  return new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

/** Render one event for one recipient. */
export function renderEvent(event: NotificationEvent): RenderedMessage {
  const holon = event.holonName || event.holonId;
  const who = event.actor?.name || event.actor?.id || 'Someone';
  const title = event.data.title || 'an item';
  const due = formatDue(event.data.due);
  const url = safeUrl(event.data.url);
  let subject: string;
  let lines: string[];
  switch (event.kind) {
    case 'invite':
      subject = `You are invited to join ${holon}`;
      lines = [
        `${who} invited you to join ${holon}${event.data.role ? ` as ${event.data.role}` : ''}.`,
      ];
      break;
    case 'task_assigned':
      subject = `New task in ${holon}: ${title}`;
      lines = [`${who} assigned you "${title}" in ${holon}.`];
      if (due) lines.push(`Due: ${due}`);
      break;
    case 'due_soon':
      subject = `Due soon in ${holon}: ${title}`;
      lines = [`"${title}" in ${holon} is coming due.`];
      if (due) lines.push(`Due: ${due}`);
      break;
    case 'mention':
      subject = `${who} mentioned you in ${holon}`;
      lines = [`${who} mentioned you on "${title}".`];
      if (event.data.excerpt) lines.push(`"${event.data.excerpt}"`);
      break;
  }
  const text = lines.join('\n') + (url ? `\n\n${url}` : '');
  return { kind: event.kind, subject, text, html: wrap(subject, lines, url), url };
}

const KIND_LABEL: Record<DigestItem['kind'], string> = {
  invite: 'Invitations',
  task_assigned: 'Assigned to you',
  due_soon: 'Due soon',
  mention: 'Mentions',
};

/** Render a daily/weekly digest. Returns null when there is nothing to say. */
export function renderDigest(
  items: DigestItem[],
  period: 'daily' | 'weekly',
): RenderedMessage | null {
  if (!items.length) return null;
  const subject = `Your ${period} Holons digest (${items.length})`;
  const groups = new Map<DigestItem['kind'], DigestItem[]>();
  for (const it of [...items].sort((a, b) => a.at.localeCompare(b.at))) {
    const g = groups.get(it.kind) ?? [];
    g.push(it);
    groups.set(it.kind, g);
  }
  const textParts: string[] = [];
  const htmlParts: string[] = [`<h2>${escapeHtml(subject)}</h2>`];
  for (const [kind, list] of groups) {
    textParts.push(KIND_LABEL[kind] + ':');
    htmlParts.push(`<h3>${KIND_LABEL[kind]}</h3><ul>`);
    for (const it of list) {
      const holon = it.holonName || it.holonId;
      const url = safeUrl(it.url);
      textParts.push(`- ${it.title} (${holon})${url ? ` ${url}` : ''}`);
      const label = escapeHtml(`${it.title} (${holon})`);
      htmlParts.push(
        `<li>${url ? `<a href="${escapeHtml(url)}">${label}</a>` : label}</li>`,
      );
    }
    htmlParts.push('</ul>');
    textParts.push('');
  }
  return {
    kind: 'digest',
    subject,
    text: textParts.join('\n').trimEnd(),
    html: `<div style="${FRAME}">${htmlParts.join('')}</div>`,
  };
}
