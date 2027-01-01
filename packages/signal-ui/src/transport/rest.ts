// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Client for bbernhard/signal-cli-rest-api (json-rpc mode): groups, sending
 * (text + base64 attachments, quoting the request), attachment download,
 * joining groups. Receiving is the websocket in `receiver.ts`.
 *
 * Why this and not signal-cli's JSON-RPC directly: the container is the
 * maintained way to run signal-cli headless, keeps the JVM (or native
 * build) and its account store out of the bot's image, exposes
 * registration / linking / captcha as plain HTTP calls the README can
 * document, and its json-rpc mode keeps one signal-cli daemon warm with a
 * websocket push — no polling. The bot stays a small Node client.
 */

export interface RestGroupMember {
  number?: string | null;
  uuid?: string | null;
}

/** `GET /v1/groups/{number}?expand=true` entry (members as objects). */
export interface RestGroup {
  /** Send/API id: `group.<base64 of internal_id>`. */
  id: string;
  /** Raw group id — what `groupInfo.groupId` carries on receive. */
  internal_id: string;
  name?: string | null;
  member?: boolean | null;
  blocked?: boolean | null;
  members?: Array<RestGroupMember | string> | null;
  admins?: Array<RestGroupMember | string> | null;
  pending_invites?: Array<RestGroupMember | string> | null;
}

export interface SendRequest {
  /** A group's `id` (`group.…`) or a recipient number/ACI. */
  recipient: string;
  message: string;
  /** `data:<mime>;filename=<name>;base64,<data>` entries. */
  attachments?: string[];
  quote?: { timestamp: number; author: string; message?: string };
}

export interface SignalApi {
  listGroups(): Promise<RestGroup[]>;
  send(req: SendRequest): Promise<void>;
  /** Put the bot's reaction on a message, or take it off (`remove`). */
  react?(req: ReactionRequest): Promise<void>;
  attachment(id: string): Promise<Buffer>;
  joinGroup(groupId: string): Promise<void>;
}

/** The bot's reaction on one message. */
export interface ReactionRequest {
  /** Where the message is: a group's API id or a person's ACI. */
  recipient: string;
  /** Who wrote the message, and when (its Signal timestamp). */
  targetAuthor: string;
  timestamp: number;
  emoji: string;
  remove?: boolean;
}

export class SignalRestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export class SignalRestClient implements SignalApi {
  private readonly base: string;

  constructor(
    baseUrl: string,
    /** The bot's account number, E.164. */
    private readonly number: string,
    private readonly http: typeof fetch = fetch,
    private readonly timeoutMs = 30_000
  ) {
    this.base = baseUrl.replace(/\/+$/, '');
  }

  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await this.http(`${this.base}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      let detail = '';
      try {
        detail = ((await res.json()) as { error?: string }).error ?? '';
      } catch {}
      // Never echo the request: it can carry message text.
      throw new SignalRestError(
        `signal-cli-rest-api ${init.method ?? 'GET'} ${path.split('?')[0].replace(this.number, '<number>')}: ${res.status} ${detail}`.trim(),
        res.status
      );
    }
    return res;
  }

  private get account(): string {
    return encodeURIComponent(this.number);
  }

  async listGroups(): Promise<RestGroup[]> {
    const res = await this.call(`/v1/groups/${this.account}?expand=true`);
    return ((await res.json()) as RestGroup[]) ?? [];
  }

  async send(req: SendRequest): Promise<void> {
    await this.call('/v2/send', {
      method: 'POST',
      body: JSON.stringify({
        number: this.number,
        recipients: [req.recipient],
        message: req.message,
        ...(req.attachments?.length
          ? { base64_attachments: req.attachments }
          : {}),
        ...(req.quote
          ? {
              quote_timestamp: req.quote.timestamp,
              quote_author: req.quote.author,
              ...(req.quote.message
                ? { quote_message: req.quote.message.slice(0, 200) }
                : {}),
            }
          : {}),
      }),
    });
  }

  async react(req: ReactionRequest): Promise<void> {
    await this.call(`/v1/reactions/${encodeURIComponent(this.number)}`, {
      method: req.remove ? 'DELETE' : 'POST',
      body: JSON.stringify({
        recipient: req.recipient,
        reaction: req.emoji,
        target_author: req.targetAuthor,
        timestamp: req.timestamp,
      }),
    });
  }

  async attachment(id: string): Promise<Buffer> {
    if (!/^[\w.-]+$/.test(id)) throw new Error('bad attachment id');
    const res = await this.call(`/v1/attachments/${encodeURIComponent(id)}`, {
      headers: { 'Content-Type': 'application/octet-stream' },
    });
    return Buffer.from(await res.arrayBuffer());
  }

  async joinGroup(groupId: string): Promise<void> {
    await this.call(
      `/v1/groups/${this.account}/${encodeURIComponent(groupId)}/join`,
      { method: 'POST' }
    );
  }
}

/** A data-URI attachment as the REST API's base64_attachments expects. */
export function attachmentDataUri(
  bytes: Uint8Array,
  type: string,
  filename: string
): string {
  return `data:${type};filename=${filename};base64,${Buffer.from(bytes).toString('base64')}`;
}
