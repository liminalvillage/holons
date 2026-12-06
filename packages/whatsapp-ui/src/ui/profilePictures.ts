// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Members' WhatsApp profile photos, rehosted on Blossom so a kiosk can show
 * them: WhatsApp's CDN URL expires, so the bytes are fetched once and hosted
 * (`hostInboundImage`, content-addressed — the same photo gives the same
 * URL). Each participant is looked at most once per `ttlMs` (a day); a photo
 * the member hides from the bot is "none", quietly. Consumed by
 * `MembershipSync` as its `profilePicture` dependency.
 */
import type { HostOutcome, Log } from '@holons/chat-ui';

export interface ProfilePicturesDeps {
  /** Baileys `sock.profilePictureUrl(jid, 'image')`. */
  pictureUrl(jid: string): Promise<string | undefined>;
  /** Host image bytes (Blossom via `hostInboundImage`). */
  host(bytes: Uint8Array): Promise<HostOutcome>;
  fetch?: typeof fetch;
  /** How long a looked-up photo is trusted (default a day). */
  ttlMs?: number;
  /** How long after a failed lookup before trying again (default an hour). */
  retryMs?: number;
  /** Largest photo downloaded (default 5 MB). */
  maxBytes?: number;
  now?: () => number;
  log?: Log;
}

interface Entry {
  at: number;
  /** The CDN path (without its expiring query) the hosted copy came from. */
  source: string | null;
  hosted: string | null;
}

const DAY = 24 * 60 * 60 * 1000;

/** A participant id → the JID WhatsApp knows them by. */
export function participantJid(id: string): string | null {
  if (id.includes('@')) return id;
  return /^\d+$/.test(id) ? `${id}@s.whatsapp.net` : null;
}

/**
 * Whether a `profilePictureUrl` failure means "no photo for you" (none set,
 * or hidden by the member's privacy settings) rather than a network fault.
 */
export function isNoPicture(err: unknown): boolean {
  const e = err as {
    output?: { statusCode?: number };
    data?: unknown;
    message?: string;
  } | null;
  const code = e?.output?.statusCode;
  if (code === 401 || code === 403 || code === 404) return true;
  return /item-not-found|not-authorized|forbidden|404|401|403/i.test(
    String(e?.message ?? '')
  );
}

export class ProfilePictures {
  private readonly cache = new Map<string, Entry>();
  private readonly failed = new Map<string, number>();
  private readonly inflight = new Map<
    string,
    Promise<string | null | undefined>
  >();

  constructor(private readonly deps: ProfilePicturesDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** The hosted photo URL; null when there is none to show; undefined when it could not tell. */
  get(participantId: string): Promise<string | null | undefined> {
    const hit = this.cache.get(participantId);
    if (hit && this.now() - hit.at < (this.deps.ttlMs ?? DAY))
      return Promise.resolve(hit.hosted);
    const lastFail = this.failed.get(participantId);
    if (
      lastFail !== undefined &&
      this.now() - lastFail < (this.deps.retryMs ?? 60 * 60 * 1000)
    )
      return Promise.resolve(hit?.hosted ?? undefined);
    const running = this.inflight.get(participantId);
    if (running) return running;
    const run = this.lookup(participantId, hit).finally(() =>
      this.inflight.delete(participantId)
    );
    this.inflight.set(participantId, run);
    return run;
  }

  private async lookup(
    participantId: string,
    prev: Entry | undefined
  ): Promise<string | null | undefined> {
    const jid = participantJid(participantId);
    if (!jid) return undefined;
    let url: string | undefined;
    try {
      url = await this.deps.pictureUrl(jid);
    } catch (err) {
      if (isNoPicture(err)) return this.remember(participantId, null, null);
      return this.fail(participantId, prev, err);
    }
    if (!url) return this.remember(participantId, null, null);
    const source = url.split('?')[0];
    // The same photo as last time: keep the hosted copy, no download.
    if (prev?.hosted && prev.source === source)
      return this.remember(participantId, source, prev.hosted);
    try {
      const bytes = await this.download(url);
      const hosted = await this.deps.host(bytes);
      if (!hosted.ok) throw new Error(hosted.reason);
      return this.remember(participantId, source, hosted.url);
    } catch (err) {
      return this.fail(participantId, prev, err);
    }
  }

  private async download(url: string): Promise<Uint8Array> {
    const res = await (this.deps.fetch ?? fetch)(url, {
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`photo download: HTTP ${res.status}`);
    const max = this.deps.maxBytes ?? 5 * 1024 * 1024;
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > max) throw new Error('photo too large');
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > max) throw new Error('photo too large');
    return bytes;
  }

  private remember(
    participantId: string,
    source: string | null,
    hosted: string | null
  ): string | null {
    this.cache.set(participantId, { at: this.now(), source, hosted });
    this.failed.delete(participantId);
    if (this.cache.size > 10000)
      this.cache.delete(this.cache.keys().next().value as string);
    return hosted;
  }

  private fail(
    participantId: string,
    prev: Entry | undefined,
    err: unknown
  ): string | null | undefined {
    this.failed.set(participantId, this.now());
    if (this.failed.size > 10000)
      this.failed.delete(this.failed.keys().next().value as string);
    this.deps.log?.debug('Profile photo lookup failed', {
      error: String((err as Error)?.message ?? err),
    });
    return prev?.hosted ?? undefined;
  }
}
