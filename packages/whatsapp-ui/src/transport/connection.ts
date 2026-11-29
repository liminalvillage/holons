// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The WhatsApp link (Baileys). Owns the socket's whole life: multi-file
 * auth state under WHATSAPP_AUTH_DIR, linking by pairing code (printed to
 * the logs) and/or QR (printed to the terminal, optionally written as a
 * PNG), reconnects with backoff, and the logged-out case — the old session
 * is set aside (renamed, never deleted) and linking starts over.
 */
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type GroupMetadata,
  type WASocket,
} from 'baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import type { Log } from '../utils/logger.js';

export interface ConnectionOptions {
  authDir: string;
  /** Bot number, digits only; enables the pairing-code flow. */
  phone: string | null;
  usePairingCode: boolean;
  qrFile: string | null;
  log: Log;
  /** Baileys asks this before fetching group metadata itself. */
  cachedGroupMetadata?: (jid: string) => Promise<GroupMetadata | undefined>;
  /** Called with every new socket (after each reconnect). */
  onSocket: (sock: WASocket) => void;
  /** Called once the link is open. */
  onOpen?: (sock: WASocket) => void;
}

export const BACKOFF_START_MS = 2_000;
export const BACKOFF_MAX_MS = 60_000;
/** Pause before relinking after a logout, so a crash loop can't hammer WhatsApp. */
export const RELINK_DELAY_MS = 30_000;

/** Status code of a Baileys disconnect error (a Boom), if any. */
export function disconnectCode(error: unknown): number | undefined {
  const e = error as { output?: { statusCode?: number } } | undefined;
  return e?.output?.statusCode;
}

export type ReconnectPlan =
  | { action: 'reconnect'; delayMs: number }
  | { action: 'relink'; delayMs: number }
  | { action: 'stop' };

/** What to do after the socket closed with `code` (pure; tested). */
export function planReconnect(
  code: number | undefined,
  attempt: number,
  stopping: boolean
): ReconnectPlan {
  if (stopping) return { action: 'stop' };
  if (code === DisconnectReason.loggedOut)
    return { action: 'relink', delayMs: RELINK_DELAY_MS };
  if (code === DisconnectReason.restartRequired)
    return { action: 'reconnect', delayMs: 0 };
  if (code === DisconnectReason.connectionReplaced) {
    // Another process is running this session: back off hard, don't fight it.
    return { action: 'reconnect', delayMs: BACKOFF_MAX_MS };
  }
  const delayMs = Math.min(
    BACKOFF_MAX_MS,
    BACKOFF_START_MS * 2 ** Math.max(0, attempt)
  );
  return { action: 'reconnect', delayMs };
}

/** `12345678` → `1234-5678` (how WhatsApp shows pairing codes). */
export function formatPairingCode(code: string): string {
  const c = code.replace(/[^A-Z0-9]/gi, '').toUpperCase();
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}

export class WhatsAppConnection {
  private sock: WASocket | null = null;
  private attempt = 0;
  private stopping = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pairingRequested = false;

  constructor(private readonly opts: ConnectionOptions) {}

  get socket(): WASocket | null {
    return this.sock;
  }

  async start(): Promise<void> {
    this.stopping = false;
    await this.connect();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    try {
      this.sock?.end(undefined);
    } catch {
      /* already closed */
    }
    this.sock = null;
  }

  private async connect(): Promise<void> {
    const { log } = this.opts;
    await fs.mkdir(this.opts.authDir, { recursive: true, mode: 0o700 });
    const { state, saveCreds } = await useMultiFileAuthState(this.opts.authDir);
    const logger = pino({ level: process.env.BAILEYS_LOG_LEVEL || 'warn' });
    let version: [number, number, number] | undefined;
    try {
      version = (await fetchLatestBaileysVersion()).version;
    } catch {
      /* fall back to the version Baileys ships with */
    }
    this.pairingRequested = false;
    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, logger),
      },
      logger,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
      ...(this.opts.cachedGroupMetadata
        ? { cachedGroupMetadata: this.opts.cachedGroupMetadata }
        : {}),
    });
    this.sock = sock;
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', update => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) void this.onQr(sock, qr, Boolean(state.creds.registered));
      if (connection === 'open') {
        this.attempt = 0;
        log.info('WhatsApp connected');
        void this.clearQrFile();
        this.opts.onOpen?.(sock);
      }
      if (connection === 'close') {
        const code = disconnectCode(lastDisconnect?.error);
        const plan = planReconnect(code, this.attempt, this.stopping);
        if (this.sock === sock) this.sock = null;
        if (plan.action === 'stop') return;
        if (plan.action === 'relink') {
          log.error(
            'WhatsApp logged this device out. Setting the old session aside and starting a fresh link — watch the logs for the pairing code / QR.'
          );
          void this.archiveAuth().finally(() => this.schedule(plan.delayMs));
          return;
        }
        this.attempt++;
        log.warn('WhatsApp connection closed, reconnecting', {
          code,
          inMs: plan.delayMs,
        });
        this.schedule(plan.delayMs);
      }
    });
    this.opts.onSocket(sock);
  }

  private schedule(delayMs: number): void {
    if (this.stopping) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect().catch(err => {
        this.opts.log.error('WhatsApp reconnect failed', {
          error: String(err),
        });
        this.attempt++;
        this.schedule(BACKOFF_MAX_MS);
      });
    }, delayMs);
  }

  private async onQr(
    sock: WASocket,
    qr: string,
    registered: boolean
  ): Promise<void> {
    const { log, phone, usePairingCode, qrFile } = this.opts;
    if (registered) return;
    if (usePairingCode && phone && !this.pairingRequested) {
      this.pairingRequested = true;
      try {
        const code = formatPairingCode(await sock.requestPairingCode(phone));
        log.info(
          `WhatsApp pairing code: ${code} — on the bot's phone open WhatsApp › Linked devices › Link a device › Link with phone number instead, and enter it.`
        );
      } catch (err) {
        log.error(
          'Could not request a pairing code (the QR below still works)',
          {
            error: String(err),
          }
        );
      }
    }
    try {
      const ascii = await QRCode.toString(qr, {
        type: 'terminal',
        small: true,
      });
      log.info(`WhatsApp QR (Linked devices › Link a device):\n${ascii}`);
      if (qrFile) {
        await fs.mkdir(dirname(qrFile), { recursive: true });
        await QRCode.toFile(qrFile, qr, { type: 'png', width: 512 });
        log.info('WhatsApp QR written', { file: qrFile });
      }
    } catch (err) {
      log.warn('Could not render the QR', { error: String(err) });
    }
  }

  private async clearQrFile(): Promise<void> {
    if (!this.opts.qrFile) return;
    await fs.rm(this.opts.qrFile, { force: true }).catch(() => undefined);
  }

  /** Rename the dead session out of the way (recoverable, not deleted). */
  private async archiveAuth(): Promise<void> {
    const dir = this.opts.authDir.replace(/\/+$/, '');
    try {
      await fs.rename(dir, `${dir}.logged-out-${Date.now()}`);
    } catch (err) {
      this.opts.log.warn('Could not set the old session aside', {
        error: String(err),
      });
    }
  }
}
