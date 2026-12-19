// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { IncomingMessage, ServerResponse } from 'node:http';

/** The service as a Node request listener; `next` takes what is not the site's. */
export function nodeHandler(service: { handle(req: Request): Promise<Response | null> }) {
  return async (req: IncomingMessage, res: ServerResponse, next?: () => void): Promise<void> => {
    // The Host header is the client's word: it picks nothing here, only the path does.
    const path = String(req.url ?? '/').replace(/^\/+/, '/');
    let answer: Response | null;
    try {
      answer = await service.handle(new Request(new URL(path, 'http://site.invalid'), { method: req.method ?? 'GET', headers: { accept: req.headers.accept ?? '', 'if-none-match': String(req.headers['if-none-match'] ?? '') } }));
    } catch {
      answer = new Response('Bad request', { status: 400 });
    }
    if (!answer) {
      if (next) return next();
      answer = new Response('Not found', { status: 404 });
    }
    const headers: Record<string, string> = {};
  answer.headers.forEach((value, name) => {
    headers[name] = value;
  });
  res.writeHead(answer.status, headers);
    res.end(req.method === 'HEAD' ? undefined : await answer.text());
  };
}
