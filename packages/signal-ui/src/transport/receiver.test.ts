// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import { SignalReceiver, receiveUrl, type SocketLike } from './receiver.js';

class FakeSocket implements SocketLike {
  handlers: Record<string, (arg?: any) => void> = {};
  closed = false;
  on(event: string, l: (arg?: any) => void): void {
    this.handlers[event] = l;
  }
  close(): void {
    this.closed = true;
  }
  emit(event: string, arg?: unknown): void {
    this.handlers[event]?.(arg);
  }
}

describe('SignalReceiver', () => {
  it('builds the websocket URL', () => {
    expect(receiveUrl('http://signal-api:8080', '+3935')).toBe(
      'ws://signal-api:8080/v1/receive/%2B3935'
    );
    expect(receiveUrl('https://x.example/', '+1')).toBe(
      'wss://x.example/v1/receive/%2B1'
    );
  });

  it('hands frames on and reconnects with backoff until stopped', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const frames: unknown[] = [];
    const r = new SignalReceiver({
      baseUrl: 'http://api',
      number: '+1',
      onFrame: f => frames.push(f),
      socket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      minDelayMs: 100,
    });
    r.start();
    sockets[0].emit('open');
    sockets[0].emit('message', JSON.stringify({ envelope: { a: 1 } }));
    sockets[0].emit('message', 'not json');
    expect(frames).toEqual([{ envelope: { a: 1 } }]);
    sockets[0].emit('close', 1006);
    await vi.advanceTimersByTimeAsync(100);
    expect(sockets).toHaveLength(2);
    sockets[1].emit('close', 1006);
    await vi.advanceTimersByTimeAsync(150);
    expect(sockets).toHaveLength(2); // backoff doubled to 200ms
    await vi.advanceTimersByTimeAsync(60);
    expect(sockets).toHaveLength(3);
    r.stop();
    expect(sockets[2].closed).toBe(true);
    sockets[2].emit('close', 1000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sockets).toHaveLength(3);
    vi.useRealTimers();
  });
});
