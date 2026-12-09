// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The image kit: one visual language for every picture the chat bots send
 * (the quest card, the Telegram boards and tables, the WhatsApp/Signal
 * boards). Line icons instead of emoji (a server may have no emoji font),
 * name-coloured avatars, rounded panels on a canvas, status tones.
 *
 * Colours come from the theme's `--qc-*` tokens (themes/theme-*.css), with
 * dark fallbacks; `PALETTES` holds the same values for the SVG boards,
 * which cannot read CSS variables.
 *
 * Pure HTML strings; the caller wraps them with `cardPage` and screenshots
 * the root element.
 */

/** Escape text for HTML (and SVG/XML attributes). */
export function html(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Line icons (24×24, stroked). */
export const ICONS: Record<string, string> = {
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
  trophy:
    '<path d="M6 9H4a2 2 0 0 1 0-4h2M18 9h2a2 2 0 0 0 0-4h-2"/><path d="M6 3h12v6a6 6 0 0 1-12 0z"/><path d="M12 15v4M8 21h8"/>',
  coins:
    '<circle cx="8" cy="8" r="6"/><path d="M18.1 10.4A6 6 0 1 1 10.3 18M7 6h1v4"/>',
  swap: '<path d="M16 3l4 4-4 4M20 7H4M8 21l-4-4 4-4M4 17h16"/>',
  role: '<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 16v-5M12 16V7M17 16v-8"/>',
  pin: '<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
  circle: '<circle cx="12" cy="12" r="9"/>',
};

/** An inline icon. */
export function icon(name: string, cls = 'qc-ico'): string {
  return (
    `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    (ICONS[name] ?? ICONS.task) +
    '</svg>'
  );
}

/** Avatar hues, picked by name so a person keeps theirs on every image. */
export const AVATAR_HUES = [262, 199, 340, 28, 160, 220, 300, 12];

export function avatarHue(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR_HUES[h % AVATAR_HUES.length];
}

export function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(w => [...w][0]?.toUpperCase() ?? '')
      .join('') || '?'
  );
}

/** A round avatar with the person's initials. */
export function avatar(name: string, size?: number): string {
  const s = size
    ? `;width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px`
    : '';
  return `<span class="qc-avatar" style="--hue:${avatarHue(name)}${s}">${html(initials(name))}</span>`;
}

/** A person: avatar + name (+ a muted note such as hours). */
export function personChip(name: string, note?: string): string {
  return (
    `<span class="qc-person">${avatar(name)}${html(name)}` +
    (note ? ` <em>${html(note)}</em>` : '') +
    '</span>'
  );
}

export type Tone = 'done' | 'open' | 'active' | 'info' | 'stop' | 'holo';

/** A small rounded label; `tone` colours it, `ico` leads it. */
export function chip(
  text: string,
  o: { tone?: Tone; ico?: string } = {}
): string {
  return (
    `<span class="hx-chip${o.tone ? ` t-${o.tone}` : ''}">` +
    (o.ico ? icon(o.ico) : '') +
    `<span class="txt">${html(text)}</span></span>`
  );
}

/** The round tick of a task: empty while open, filled green once done. */
export function tick(done: boolean): string {
  return `<span class="hx-tick${done ? ' on' : ''}">${icon('check')}</span>`;
}

/** Shared tokens and atoms (avatars, chips, icons) for `.qc` and `.hx`. */
export const BASE_CSS = `
.qc,.hx{
  --surface:var(--qc-surface,#161f30);--raised:var(--qc-raised,#1e293b);
  --ink:var(--qc-ink,#f8fafc);--ink2:var(--qc-ink-2,#cbd5e1);
  --muted:var(--qc-muted,#8b98ad);--line:var(--qc-line,rgba(148,163,184,.16));
  --done-ink:var(--qc-done-ink,#4ade80);--open-ink:var(--qc-open-ink,#fbbf24);
  --active-ink:var(--qc-active-ink,#a5b4fc);--info-ink:var(--qc-info-ink,#93c5fd);
  --stop-ink:var(--qc-stop-ink,#fca5a5);
  --tone:#6366f1;--tone-bg:rgba(99,102,241,.14);--tone-ink:var(--active-ink);
  box-sizing:border-box;max-width:none;margin:0;padding:22px;
  background:var(--qc-canvas,#0b1220);border:0;border-radius:0;
  box-shadow:none;opacity:1;overflow:visible;color:var(--ink);
  font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'DejaVu Sans',sans-serif;
  -webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums;
}
.qc *,.qc *::before,.qc *::after,.hx *,.hx *::before,.hx *::after{box-sizing:border-box}
.tone-done{--tone:#16a34a;--tone-bg:rgba(34,197,94,.15);--tone-ink:var(--done-ink)}
.tone-open{--tone:#f59e0b;--tone-bg:rgba(245,158,11,.15);--tone-ink:var(--open-ink)}
.tone-active{--tone:#6366f1;--tone-bg:rgba(99,102,241,.16);--tone-ink:var(--active-ink)}
.tone-info{--tone:#3b82f6;--tone-bg:rgba(59,130,246,.15);--tone-ink:var(--info-ink)}
.tone-stop{--tone:#ef4444;--tone-bg:rgba(239,68,68,.15);--tone-ink:var(--stop-ink)}
.qc-ico{width:16px;height:16px;flex:none}
.qc-avatar{display:inline-grid;place-items:center;flex:none;width:28px;height:28px;border-radius:50%;
  font-size:12px;font-weight:800;color:#fff;line-height:1;
  background:linear-gradient(135deg,hsl(var(--hue) 70% 58%),hsl(calc(var(--hue) + 30) 70% 46%))}
.qc-person{display:inline-flex;align-items:center;gap:8px;padding:3px 12px 3px 3px;
  border-radius:999px;background:var(--raised);font-size:14px;font-weight:600;color:var(--ink)}
.qc-person em{font-style:normal;font-weight:600;color:var(--muted);font-size:12px}
.hx-chip{display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:999px;
  background:var(--raised);color:var(--ink2);font-size:13px;font-weight:600;max-width:100%}
.hx-chip .txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hx-chip .qc-ico{width:14px;height:14px}
.hx-chip.t-done{background:rgba(34,197,94,.15);color:var(--done-ink)}
.hx-chip.t-open{background:rgba(245,158,11,.15);color:var(--open-ink)}
.hx-chip.t-active{background:rgba(99,102,241,.16);color:var(--active-ink)}
.hx-chip.t-info{background:rgba(59,130,246,.15);color:var(--info-ink)}
.hx-chip.t-stop{background:rgba(239,68,68,.15);color:var(--stop-ink)}
.hx-chip.t-holo{background:rgba(56,189,248,.14);color:#38bdf8}
.hx-tick{flex:none;display:grid;place-items:center;width:28px;height:28px;
  border-radius:50%;border:2.5px solid var(--muted);color:transparent}
.hx-tick.on{background:#22c55e;border-color:#22c55e;color:#fff}
.hx-tick .qc-ico{width:16px;height:16px;stroke-width:3.2}
`;

/** Boards and tables. */
export const BOARD_CSS = `
.hx{width:var(--w,720px)}
.hx-panel{position:relative;overflow:hidden;background:var(--surface);border:1px solid var(--line);
  border-radius:22px;box-shadow:0 1px 0 rgba(255,255,255,.04) inset,0 18px 40px -18px rgba(0,0,0,.55)}
.hx-panel::before{content:"";position:absolute;inset:0 0 auto 0;height:4px;background:var(--tone)}
.hx-head{display:flex;align-items:flex-end;gap:16px;padding:24px 26px 18px}
.hx-head .hx-htext{flex:1;min-width:0}
.hx-kicker{display:flex;align-items:center;gap:7px;font-size:13px;font-weight:600;
  letter-spacing:.02em;text-transform:uppercase;color:var(--muted)}
.hx-title{margin:6px 0 0;font-size:28px;line-height:1.15;font-weight:800;letter-spacing:-.02em;color:var(--ink)}
.hx-sub{margin-top:4px;font-size:14px;color:var(--muted)}
.hx-count{flex:none;display:inline-flex;align-items:center;gap:7px;padding:6px 12px;border-radius:999px;
  font-size:13px;font-weight:700;background:var(--tone-bg);color:var(--tone-ink)}
.hx-count .dot{width:8px;height:8px;border-radius:50%;background:var(--tone)}
.hx-list{padding:0 14px 10px}
.hx-row{display:flex;align-items:center;gap:14px;padding:14px 12px;border-top:1px solid var(--line)}
.hx-lead{flex:none;display:grid;place-items:center;width:40px;min-height:40px}
.hx-lead .qc-avatar{width:40px;height:40px;font-size:15px}
.hx-lead.ico{width:40px;height:40px;border-radius:12px;background:var(--raised);color:var(--tone-ink)}
.hx-lead.ico .qc-ico{width:20px;height:20px}
.hx-main{flex:1;min-width:0}
.hx-rt{font-size:17px;line-height:1.3;font-weight:700;color:var(--ink);overflow-wrap:anywhere}
.hx-row.done .hx-rt{color:var(--muted);text-decoration:line-through;
  text-decoration-thickness:2px;text-decoration-color:rgba(34,197,94,.8)}
.hx-rs{margin-top:3px;font-size:14px;line-height:1.45;color:var(--ink2);overflow-wrap:anywhere;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.hx-tags{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.hx-tags .qc-person{font-size:13px}
.hx-tags .qc-person .qc-avatar{width:24px;height:24px;font-size:10px}
.hx-group{display:flex;align-items:flex-start;gap:8px;margin-top:8px}
.hx-group>.lbl{flex:none;width:74px;padding-top:5px;font-size:12px;font-weight:700;
  text-transform:uppercase;letter-spacing:.03em;color:var(--muted)}
.hx-group>.hx-tags{margin-top:0}
.hx-trail{flex:none;display:flex;align-items:center;gap:12px;color:var(--muted);font-size:14px;font-weight:600}
.hx-stat{display:inline-flex;align-items:center;gap:5px}
.hx-empty{padding:34px 26px 40px;text-align:center;color:var(--muted);font-size:15px;line-height:1.5}
.hx-foot{display:flex;align-items:center;gap:10px;padding:12px 26px;border-top:1px solid var(--line);
  font-size:13px;color:var(--muted)}
.hx-tablewrap{padding:0 14px 12px}
.hx-table{width:100%;border-collapse:separate;border-spacing:0;font-size:15px;color:var(--ink)}
.hx-table th{padding:10px 12px;font-size:11.5px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;
  color:var(--muted);text-align:right;border-bottom:1px solid var(--line);white-space:normal;vertical-align:bottom}
.hx-table td{padding:12px;text-align:right;border-top:1px solid var(--line);font-weight:600;white-space:nowrap}
.hx-table tr:first-child td{border-top:0}
.hx-table .l{text-align:left}
.hx-table .c{text-align:center}
.hx-table .who{display:flex;align-items:center;gap:10px;font-weight:700;white-space:normal}
.hx-table .who small{display:block;font-size:12px;font-weight:500;color:var(--muted)}
.hx-table th.v{text-align:right;padding:12px}
.hx-table th.v>span{display:inline-block;writing-mode:vertical-rl;transform:rotate(180deg);text-align:left}
.hx-table .pos{color:var(--done-ink)}
.hx-table .neg{color:var(--stop-ink)}
.hx-table .zero{color:var(--muted);font-weight:500}
.hx-table .em{font-weight:800}
.hx-table tr.top td{background:rgba(245,158,11,.06)}
.hx-rank{display:inline-grid;place-items:center;width:30px;height:30px;border-radius:50%;
  background:var(--raised);color:var(--ink2);font-size:13px;font-weight:800}
.hx-rank.r1{background:linear-gradient(135deg,#fde047,#f59e0b);color:#422006}
.hx-rank.r2{background:linear-gradient(135deg,#e5e7eb,#9ca3af);color:#111827}
.hx-rank.r3{background:linear-gradient(135deg,#fdba74,#c2410c);color:#fff}
.hx-bar{display:inline-block;vertical-align:middle;width:64px;height:6px;margin-left:8px;border-radius:3px;
  background:var(--raised);overflow:hidden}
.hx-bar>i{display:block;height:100%;background:var(--tone);border-radius:3px}
.hx-stats{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;padding:0 26px 24px}
.hx-statcard{padding:14px 16px;border-radius:16px;background:var(--raised)}
.hx-statcard b{display:block;font-size:22px;font-weight:800;color:var(--ink)}
.hx-statcard span{font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.03em;color:var(--muted)}
.hx-figure{padding:0 18px 8px}
.hx-figure svg{display:block;width:100%;height:auto}
`;

export interface BoardRow {
  /** Leading avatar/tick/icon (HTML from `avatar`, `tick`, `leadIcon`). */
  lead?: string;
  title: string;
  /** Muted line under the title (text). */
  sub?: string;
  /** Chips under the title (HTML). */
  tags?: string[];
  /** Labelled chip groups ("Needs: …", "Offers: …"). */
  groups?: { label: string; tags: string[] }[];
  /** Right-hand side (HTML), e.g. counts. */
  trail?: string;
  /** Strike the title through (a finished task). */
  done?: boolean;
}

/** A leading icon tile for a row. */
export function leadIcon(name: string): string {
  return `<span class="hx-lead ico">${icon(name)}</span>`;
}

export interface BoardOptions {
  /** The root's class (the screenshot selector), e.g. `status-table-container`. */
  rootClass: string;
  /** Small caps line above the title (the holon's name). */
  kicker?: string;
  /** The kicker's icon. */
  ico?: string;
  title: string;
  subtitle?: string;
  /** Pill on the right of the header (count, status). */
  count?: string;
  tone?: Tone;
  /** List rows (else `body`). */
  rows?: BoardRow[];
  /** Body HTML instead of rows (a table, a chart). */
  body?: string;
  /** Shown when there are no rows and no body. */
  empty?: string;
  footer?: string;
  /** Root width in px (default 720). */
  width?: number;
}

function rowHtml(r: BoardRow): string {
  const lead = r.lead
    ? r.lead.startsWith('<span class="hx-lead')
      ? r.lead
      : `<span class="hx-lead">${r.lead}</span>`
    : '';
  const groups = (r.groups ?? [])
    .filter(g => g.tags.length)
    .map(
      g =>
        `<div class="hx-group"><span class="lbl">${html(g.label)}</span><div class="hx-tags">${g.tags.join('')}</div></div>`
    )
    .join('');
  return (
    `<div class="hx-row${r.done ? ' done' : ''}">${lead}` +
    `<div class="hx-main"><div class="hx-rt">${html(r.title)}</div>` +
    (r.sub ? `<div class="hx-rs">${html(r.sub)}</div>` : '') +
    (r.tags?.length ? `<div class="hx-tags">${r.tags.join('')}</div>` : '') +
    groups +
    `</div>` +
    (r.trail ? `<div class="hx-trail">${r.trail}</div>` : '') +
    `</div>`
  );
}

/** A board: header, then rows (or a table/figure), on the shared canvas. */
export function boardElement(o: BoardOptions): string {
  const tone = o.tone ?? 'active';
  const head =
    `<header class="hx-head"><div class="hx-htext">` +
    (o.kicker
      ? `<div class="hx-kicker">${o.ico ? icon(o.ico) : ''}${html(o.kicker)}</div>`
      : '') +
    `<h1 class="hx-title">${html(o.title)}</h1>` +
    (o.subtitle ? `<div class="hx-sub">${html(o.subtitle)}</div>` : '') +
    `</div>` +
    (o.count
      ? `<span class="hx-count"><span class="dot"></span>${html(o.count)}</span>`
      : '') +
    `</header>`;
  const content = o.body
    ? o.body
    : o.rows?.length
      ? `<div class="hx-list">${o.rows.map(rowHtml).join('')}</div>`
      : `<div class="hx-empty">${html(o.empty ?? '')}</div>`;
  return (
    `<div class="${html(o.rootClass)} hx tone-${tone}" style="--w:${o.width ?? 720}px">` +
    `<style>${BASE_CSS}${BOARD_CSS}</style>` +
    `<section class="hx-panel">${head}${content}` +
    (o.footer ? `<footer class="hx-foot">${o.footer}</footer>` : '') +
    `</section></div>`
  );
}

/** Colours for the SVG boards (resvg cannot read CSS variables). */
export interface Palette {
  canvas: string;
  surface: string;
  raised: string;
  ink: string;
  ink2: string;
  muted: string;
  line: string;
  accent: string;
  done: string;
  doneInk: string;
  open: string;
  openInk: string;
  info: string;
  infoInk: string;
}

export const PALETTES: Record<'dark' | 'light', Palette> = {
  dark: {
    canvas: '#0b1220',
    surface: '#161f30',
    raised: '#1e293b',
    ink: '#f8fafc',
    ink2: '#cbd5e1',
    muted: '#8b98ad',
    line: '#253146',
    accent: '#6366f1',
    done: '#22c55e',
    doneInk: '#4ade80',
    open: '#f59e0b',
    openInk: '#fbbf24',
    info: '#3b82f6',
    infoInk: '#93c5fd',
  },
  light: {
    canvas: '#eef1f6',
    surface: '#ffffff',
    raised: '#f1f4f9',
    ink: '#0f172a',
    ink2: '#334155',
    muted: '#64748b',
    line: '#e2e8f0',
    accent: '#6366f1',
    done: '#22c55e',
    doneInk: '#15803d',
    open: '#f59e0b',
    openInk: '#b45309',
    info: '#3b82f6',
    infoInk: '#1d4ed8',
  },
};
