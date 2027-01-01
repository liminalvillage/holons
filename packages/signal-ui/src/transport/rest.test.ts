// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import {
  SignalRestClient,
  SignalRestError,
  attachmentDataUri,
} from './rest.js';

function client(response: () => Response) {
  const http = vi.fn(async (..._args: unknown[]) => response());
  return {
    http,
    api: new SignalRestClient(
      'http://signal-api:8080/',
      '+393510000000',
      http as unknown as typeof fetch
    ),
  };
}

describe('SignalRestClient', () => {
  it('lists groups expanded', async () => {
    const { http, api } = client(
      () => new Response(JSON.stringify([{ id: 'group.x', internal_id: 'x' }]))
    );
    expect(await api.listGroups()).toEqual([
      { id: 'group.x', internal_id: 'x' },
    ]);
    expect(http.mock.calls[0][0]).toBe(
      'http://signal-api:8080/v1/groups/%2B393510000000?expand=true'
    );
  });

  it('puts a reaction on a message, and takes it off', async () => {
    const { http, api } = client(() => new Response(null, { status: 204 }));
    const target = {
      recipient: 'group.x',
      targetAuthor: 'uuid-ada',
      timestamp: 1700000000001,
      emoji: '👀',
    };
    await api.react(target);
    await api.react({ ...target, remove: true });
    const [url, put] = http.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://signal-api:8080/v1/reactions/%2B393510000000');
    expect(put.method).toBe('POST');
    expect(JSON.parse(String(put.body))).toEqual({
      recipient: 'group.x',
      reaction: '👀',
      target_author: 'uuid-ada',
      timestamp: 1700000000001,
    });
    expect((http.mock.calls[1] as [string, RequestInit])[1].method).toBe(
      'DELETE'
    );
  });

  it('sends text, attachments and the quote in one call', async () => {
    const { http, api } = client(
      () => new Response('{"timestamp":1}', { status: 201 })
    );
    await api.send({
      recipient: 'group.x',
      message: 'hi',
      attachments: ['data:image/png;filename=a.png;base64,AA=='],
      quote: { timestamp: 5, author: 'uuid', message: 'q' },
    });
    const [url, init] = http.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://signal-api:8080/v2/send');
    expect(JSON.parse(String(init.body))).toEqual({
      number: '+393510000000',
      recipients: ['group.x'],
      message: 'hi',
      base64_attachments: ['data:image/png;filename=a.png;base64,AA=='],
      quote_timestamp: 5,
      quote_author: 'uuid',
      quote_message: 'q',
    });
  });

  it('errors without echoing the number or message', async () => {
    const { api } = client(
      () => new Response(JSON.stringify({ error: 'nope' }), { status: 400 })
    );
    const err = await api
      .send({ recipient: 'group.x', message: 'secret text' })
      .catch(e => e);
    expect(err).toBeInstanceOf(SignalRestError);
    expect(String(err.message)).not.toMatch(/secret text|393510000000/);
  });

  it('downloads attachments by safe id only', async () => {
    const { api } = client(() => new Response(new Uint8Array([1, 2, 3])));
    expect([...(await api.attachment('abc.jpg'))]).toEqual([1, 2, 3]);
    await expect(api.attachment('../etc/passwd')).rejects.toThrow(
      /bad attachment id/
    );
  });

  it('builds data-URI attachments', () => {
    expect(
      attachmentDataUri(new Uint8Array([0xff]), 'image/jpeg', 'p.jpg')
    ).toBe('data:image/jpeg;filename=p.jpg;base64,/w==');
  });
});
