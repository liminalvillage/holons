// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The pictures one agent turn may show, and the ones it chose to.
 *
 * Sandbox rule: a reply can only carry a picture the turn has legitimately
 * seen — one that came back from a tool call (every tool is pinned to the
 * group's holon, so those are the holon's own pictures), a photo the member
 * sent with the message, or an image rendered in-process. A URL the model
 * makes up, or one a member typed, is never fetched.
 *
 * When the model attaches nothing, the picture of the single record the turn
 * looked at is attached automatically — never one picked out of a list.
 */
import {
  pictureSource,
  recordPictures,
  type RecordPicture,
} from '@holons/core/media';
import { MAX_REPLY_IMAGES, type ReplyImage } from './reply.js';

interface Known extends RecordPicture {
  /** Where the turn saw it. */
  origin: 'tool' | 'inbound';
  /** Seen in a result that listed several records. */
  inList: boolean;
}

/** Records in a value: objects with an id and something a person would name. */
function countRecords(value: unknown, depth = 0): number {
  if (!value || typeof value !== 'object' || depth > 6) return 0;
  if (Array.isArray(value))
    return value.reduce((n: number, v) => n + countRecords(v, depth + 1), 0);
  const rec = value as Record<string, unknown>;
  const self =
    rec.id != null &&
    ['title', 'name', 'picture', 'description'].some(k => rec[k] != null)
      ? 1
      : 0;
  let n = self;
  for (const [k, v] of Object.entries(rec)) {
    if (k === 'participants' || k === 'hosts') continue; // people, not records
    n += countRecords(v, depth + 1);
  }
  return n;
}

/** The record under a result's `task` / `event` key, when there is one. */
function singleRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  for (const key of ['task', 'event']) {
    const r = v[key];
    if (r && typeof r === 'object' && !Array.isArray(r)) {
      const rec = r as Record<string, unknown>;
      if (rec.id != null && rec.title != null) return rec;
    }
  }
  return null;
}

function parseJson(content: string): unknown {
  const s = content.trim();
  if (!s.startsWith('{') && !s.startsWith('[')) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function toReplyImage(picture: string, caption?: string): ReplyImage | null {
  const src = pictureSource(picture);
  if (!src) return null;
  if (src.kind === 'url' && /^https?:\/\//i.test(src.url))
    return { kind: 'url', url: src.url, ...(caption ? { caption } : {}) };
  if (src.kind === 'inline')
    return {
      kind: 'inline',
      dataUri: src.url,
      ...(caption ? { caption } : {}),
    };
  // A Telegram file_id opens only with that bot's token; a relative URL has
  // no host to fetch from. Neither can be shown from here.
  return null;
}

export interface TurnMediaOptions {
  /**
   * Attach the single looked-up record's picture when the model attached
   * nothing (CHAT_AUTO_ATTACH_PICTURES, default true).
   */
  autoAttach?: boolean;
}

export class TurnMedia {
  private readonly known = new Map<string, Known>();
  private readonly chosen: ReplyImage[] = [];
  private readonly autoAttach: boolean;
  private focus: Record<string, unknown> | null = null;
  private card: ReplyImage | null = null;
  private cardCoversPicture = false;

  constructor(options: TurnMediaOptions = {}) {
    this.autoAttach = options.autoAttach ?? true;
  }

  /** Learn the pictures in a (successful, holon-scoped) tool result. */
  observeToolResult(content: string): void {
    const parsed = parseJson(content);
    if (!parsed) return;
    // The one task/event a tool wrote or fetched (`{ task: {...} }`); the
    // last one wins, so a create-then-update turn shows the final state.
    const one = singleRecord(parsed);
    if (one) this.focus = one;
    const pics = recordPictures(parsed);
    if (!pics.length) return;
    const inList = countRecords(parsed) > 1;
    for (const p of pics) {
      const prev = this.known.get(p.picture);
      this.known.set(p.picture, {
        ...p,
        origin: 'tool',
        inList: inList || Boolean(prev?.inList),
      });
    }
  }

  /** A photo the member sent with this message (already hosted). */
  addInbound(url: string): void {
    this.known.set(url, { picture: url, origin: 'inbound', inList: false });
  }

  /** The pictures the turn may attach (for the tool's own error message). */
  available(): RecordPicture[] {
    return [...this.known.values()].map(({ picture, id, title }) => ({
      picture,
      ...(id ? { id } : {}),
      ...(title ? { title } : {}),
    }));
  }

  /**
   * Attach a picture the turn has seen, named by its URL/value or by the id
   * (or exact title) of the record it belongs to.
   */
  attach(
    ref: string,
    caption?: string
  ): { ok: true; picture: string } | { ok: false; error: string } {
    const want = ref.trim();
    if (!want) return { ok: false, error: 'name the picture to attach' };
    if (this.chosen.length >= MAX_REPLY_IMAGES)
      return {
        ok: false,
        error: `at most ${MAX_REPLY_IMAGES} pictures per reply`,
      };
    const lower = want.toLowerCase();
    const hit =
      this.known.get(want) ??
      [...this.known.values()].find(
        k => k.id === want || k.title?.toLowerCase() === lower
      );
    if (!hit)
      return {
        ok: false,
        error:
          "that picture was not returned by any tool in this turn (only pictures from this group's holon can be shown). Look the record up first.",
      };
    const img = toReplyImage(hit.picture, caption);
    if (!img)
      return {
        ok: false,
        error:
          'that picture is stored in a form this chat cannot show (e.g. a Telegram-only file).',
      };
    if (!this.isChosen(hit.picture)) this.chosen.push(img);
    return { ok: true, picture: hit.picture };
  }

  /** An image rendered in-process (QR code, chart). */
  addRendered(bytes: Uint8Array, type: string, caption?: string): boolean {
    if (this.chosen.length >= MAX_REPLY_IMAGES) return false;
    this.chosen.push({
      kind: 'bytes',
      bytes,
      type,
      ...(caption ? { caption } : {}),
    });
    return true;
  }

  /** Whether the model chose pictures itself (attach_picture, boards, QR). */
  hasChosen(): boolean {
    return this.chosen.length > 0;
  }

  /** The single task/event record this turn wrote or looked up, if any. */
  focusRecord(): Record<string, unknown> | null {
    return this.focus;
  }

  /**
   * The rendered card of the focus record, sent when the model attached
   * nothing itself. A card with the record's picture inside it replaces the
   * picture; one without it goes first, followed by the picture.
   */
  setCard(
    bytes: Uint8Array,
    type: string,
    opts: { coversPicture?: boolean } = {}
  ): void {
    this.card = { kind: 'bytes', bytes, type };
    this.cardCoversPicture = Boolean(opts.coversPicture);
  }

  private isChosen(picture: string): boolean {
    return this.chosen.some(
      c =>
        (c.kind === 'url' && c.url === picture) ||
        (c.kind === 'inline' && c.dataUri === picture)
    );
  }

  /**
   * The picture to attach when the model attached none: the one tool
   * picture the turn saw, when it came from a single-record result.
   */
  automatic(): ReplyImage | null {
    if (!this.autoAttach) return null;
    const fromTools = [...this.known.values()].filter(k => k.origin === 'tool');
    if (fromTools.length !== 1 || fromTools[0].inList) return null;
    return toReplyImage(fromTools[0].picture);
  }

  /** The images to send with the reply. */
  images(): ReplyImage[] {
    if (this.chosen.length) return [...this.chosen];
    if (this.card && this.cardCoversPicture) return [this.card];
    const auto = this.automatic();
    return [this.card, auto].filter((i): i is ReplyImage => i != null);
  }
}
