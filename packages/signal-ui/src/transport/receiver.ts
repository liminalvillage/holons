// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The receive side: signal-cli-rest-api's websocket
 * (`ws://…/v1/receive/{number}`, json-rpc mode). Reconnects with capped
 * backoff; every frame is handed on as parsed JSON.
 */
import WebSocket from 'ws';
import type { Log } from '@holons/chat-ui';

/** The slice of a websocket the receiver uses (mockable). */
export interface SocketLike {
  on(event: 'open', l: () => void): void;
  on(event: 'message', l: (data: unknown) => void): void;
  on(event: 'close', l: (code: number) => void): void;
  on(event: 'error', l: (err: Error) => void): void;
  close(): void;
}

export type SocketFactory = (url: string) => SocketLike;

export interface ReceiverOptions {
  baseUrl: string;
  number: string;
  onFrame: (frame: unknown) => void;
  log?: Log;
  socket?: SocketFactory;
  /** Backoff bounds (ms). */
  minDelayMs?: number;
  maxDelayMs?: number;
}

export function receiveUrl(baseUrl: string, number: string): string {
  const u = new URL(
    baseUrl.replace(/\/+$/, '') + `/v1/receive/${encodeURIComponent(number)}`
  );
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.toString();
}

export class SignalReceiver {
  private sock: SocketLike | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private stopped = true;

  constructor(private readonly opts: ReceiverOptions) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.sock?.close();
    this.sock = null;
  }

  private connect(): void {
    const url = receiveUrl(this.opts.baseUrl, this.opts.number);
    const make: SocketFactory =
      this.opts.socket ?? (u => new WebSocket(u) as unknown as SocketLike);
    const sock = make(url);
    this.sock = sock;
    sock.on('open', () => {
      this.attempts = 0;
      this.opts.log?.info('Signal receive stream connected');
    });
    sock.on('message', data => {
      let frame: unknown;
      try {
        frame = JSON.parse(String(data));
      } catch {
        return;
      }
      try {
        this.opts.onFrame(frame);
      } catch (err) {
        this.opts.log?.error('Signal frame handler failed', {
          error: String(err),
        });
      }
    });
    sock.on('error', err =>
      this.opts.log?.warn('Signal receive stream error', { error: err.message })
    );
    sock.on('close', code => {
      if (this.sock === sock) this.sock = null;
      if (this.stopped) return;
      const min = this.opts.minDelayMs ?? 1000;
      const max = this.opts.maxDelayMs ?? 60_000;
      const delay = Math.min(max, min * 2 ** this.attempts++);
      this.opts.log?.warn('Signal receive stream closed, reconnecting', {
        code,
        delay,
      });
      this.timer = setTimeout(() => this.connect(), delay);
    });
  }
}
