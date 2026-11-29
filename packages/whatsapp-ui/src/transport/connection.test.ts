// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ── Baileys, mocked ────────────────────────────────────────────────────
const sockets: FakeSocket[] = [];
let registered = false;

class FakeSocket {
  ev = new EventEmitter();
  user = { id: '393515758241:1@s.whatsapp.net' };
  requestPairingCode = vi.fn(async () => 'ABCD1234');
  end = vi.fn();
  groupMetadata = vi.fn();
}

vi.mock('baileys', () => ({
  default: vi.fn(() => {
    const s = new FakeSocket();
    sockets.push(s);
    return s;
  }),
  Browsers: { ubuntu: (b: string) => ['Ubuntu', b, '1'] },
  DisconnectReason: {
    loggedOut: 401,
    restartRequired: 515,
    connectionReplaced: 440,
    connectionLost: 408,
  },
  fetchLatestBaileysVersion: vi.fn(async () => ({ version: [2, 3000, 1] })),
  makeCacheableSignalKeyStore: vi.fn((k: unknown) => k),
  useMultiFileAuthState: vi.fn(async () => ({
    state: { creds: { registered }, keys: {} },
    saveCreds: vi.fn(),
  })),
}));
vi.mock('qrcode', () => ({
  default: {
    toString: vi.fn(async () => '[qr]'),
    toFile: vi.fn(async (file: string) => writeFile(file, 'png')),
  },
}));

const {
  WhatsAppConnection,
  formatPairingCode,
  planReconnect,
  BACKOFF_MAX_MS,
  RELINK_DELAY_MS,
} = await import('./connection.js');

function logger() {
  const lines: string[] = [];
  const push = (m: string) => void lines.push(m);
  return { lines, log: { info: push, warn: push, error: push, debug: push } };
}

const boom = (statusCode: number) => ({ output: { statusCode } });
const flush = () => vi.advanceTimersByTimeAsync(1);

describe('planReconnect', () => {
  it('backs off exponentially and caps', () => {
    expect(planReconnect(408, 0, false)).toEqual({
      action: 'reconnect',
      delayMs: 2000,
    });
    expect(planReconnect(408, 3, false)).toEqual({
      action: 'reconnect',
      delayMs: 16000,
    });
    expect(planReconnect(undefined, 20, false)).toEqual({
      action: 'reconnect',
      delayMs: BACKOFF_MAX_MS,
    });
  });
  it('restarts at once when WhatsApp asks, relinks when logged out, stops when stopping', () => {
    expect(planReconnect(515, 5, false)).toEqual({
      action: 'reconnect',
      delayMs: 0,
    });
    expect(planReconnect(401, 0, false)).toEqual({
      action: 'relink',
      delayMs: RELINK_DELAY_MS,
    });
    expect(planReconnect(440, 0, false)).toEqual({
      action: 'reconnect',
      delayMs: BACKOFF_MAX_MS,
    });
    expect(planReconnect(408, 0, true)).toEqual({ action: 'stop' });
  });
  it('formats pairing codes', () => {
    expect(formatPairingCode('abcd1234')).toBe('ABCD-1234');
  });
});

describe('WhatsAppConnection (mocked Baileys)', () => {
  let dir: string;
  beforeEach(async () => {
    sockets.length = 0;
    registered = false;
    dir = await mkdtemp(join(tmpdir(), 'wa-'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('prints a pairing code once and a QR, and writes the QR PNG', async () => {
    const { lines, log } = logger();
    const qrFile = join(dir, 'qr', 'link.png');
    const c = new WhatsAppConnection({
      authDir: join(dir, 'auth'),
      phone: '393515758241',
      usePairingCode: true,
      qrFile,
      log,
      onSocket: () => {},
    });
    await c.start();
    sockets[0].ev.emit('connection.update', { qr: 'qr-1' });
    sockets[0].ev.emit('connection.update', { qr: 'qr-2' });
    await vi.waitFor(() =>
      expect(
        lines.some(l => l.includes('QR written') || l === 'WhatsApp QR written')
      ).toBe(true)
    );
    expect(sockets[0].requestPairingCode).toHaveBeenCalledTimes(1);
    expect(sockets[0].requestPairingCode).toHaveBeenCalledWith('393515758241');
    expect(lines.some(l => l.includes('ABCD-1234'))).toBe(true);
    expect(await readdir(join(dir, 'qr'))).toEqual(['link.png']);
    await c.stop();
  });

  it('does not ask to link an already-registered session', async () => {
    registered = true;
    const { log } = logger();
    const c = new WhatsAppConnection({
      authDir: join(dir, 'auth'),
      phone: '393515758241',
      usePairingCode: true,
      qrFile: null,
      log,
      onSocket: () => {},
    });
    await c.start();
    sockets[0].ev.emit('connection.update', { qr: 'qr-1' });
    await flush();
    expect(sockets[0].requestPairingCode).not.toHaveBeenCalled();
    await c.stop();
  });

  it('reconnects with a fresh socket after a drop and hands it to the UI', async () => {
    const { log } = logger();
    const onSocket = vi.fn();
    const c = new WhatsAppConnection({
      authDir: join(dir, 'auth'),
      phone: null,
      usePairingCode: false,
      qrFile: null,
      log,
      onSocket,
    });
    await c.start();
    sockets[0].ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: boom(408), date: new Date() },
    });
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    expect(onSocket).toHaveBeenCalledTimes(2);
    await c.stop();
  });

  it('on logout, sets the old session aside (not deleted) and relinks', async () => {
    const { lines, log } = logger();
    const authDir = join(dir, 'auth');
    const c = new WhatsAppConnection({
      authDir,
      phone: null,
      usePairingCode: false,
      qrFile: null,
      log,
      onSocket: () => {},
    });
    await c.start();
    await writeFile(join(authDir, 'creds.json'), '{}');
    sockets[0].ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: boom(401), date: new Date() },
    });
    await vi.waitFor(async () =>
      expect(
        (await readdir(dir)).some(f => f.startsWith('auth.logged-out-'))
      ).toBe(true)
    );
    expect(lines.some(l => l.includes('logged this device out'))).toBe(true);
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(RELINK_DELAY_MS);
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    await c.stop();
  });

  it('does not reconnect once stopped', async () => {
    const { log } = logger();
    const c = new WhatsAppConnection({
      authDir: join(dir, 'auth'),
      phone: null,
      usePairingCode: false,
      qrFile: null,
      log,
      onSocket: () => {},
    });
    await c.start();
    const s = sockets[0];
    await c.stop();
    s.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: boom(408), date: new Date() },
    });
    await vi.advanceTimersByTimeAsync(BACKOFF_MAX_MS);
    expect(sockets).toHaveLength(1);
  });
});
