// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * What a group-chat bot says without being asked. On an interval it walks
 * the bound groups (one holon each, often one group per holon) and posts:
 *
 *   - due reminders (`@holons/core/scheduler`, lens `reminders`), at most
 *     once each: the record is settled in core (`settleReminder`) BEFORE the
 *     post, and one that fell due longer ago than the grace is recorded as
 *     missed and never posted (a bot offline for a week does not flood);
 *   - tasks and events starting now (`@holons/core/tasks` `startingQuests`,
 *     recurring series expanded read-side), once per occurrence;
 *   - join requests waiting for the holon's admins (`@holons/core/holons`
 *     `joinAnnouncement`), once per request — a newer ask from the same key
 *     is posted again.
 *
 * The "already said" memory is in the holon (chat notices, lens
 * `chatnotices`), written before each post, so a restart or a second bot
 * on the same holon does not repeat it. Reads are pulls on the interval —
 * no standing subscription per holon. Transport-neutral: the bot hands in
 * `send` (WhatsApp `sendToGroup`).
 */
import type { ChatBinding } from '@holons/core/sandbox';
import {
  DEFAULT_REMINDER_GRACE_MS,
  joinNoticeId,
  reminderVerdict,
  settleReminder,
  staleNotices,
  startNoticeId,
  type ChatNotice,
  type Reminder,
} from '@holons/core/scheduler';
import {
  startingQuests,
  type Quest,
  type StartingQuest,
} from '@holons/core/tasks';
import {
  joinAnnouncement,
  type JoinReadiness,
  type JoinRequest,
} from '@holons/core/holons';
import { userName } from '@holons/core/identity';
import type { GroupHistories } from './history.js';
import { textReply, type ChatReply } from './media/reply.js';
import type { Log } from './types.js';

/** Default poll interval (CHAT_PROACTIVE_SECONDS). */
export const PROACTIVE_INTERVAL_MS = 60_000;

/**
 * How far back each tick looks for starts. Wider than the interval, so a
 * slow or failed tick (or a restart) does not drop a start; the notices
 * keep it from being said twice.
 */
export const MIN_START_LOOKBACK_MS = 10 * 60_000;

/** At most this many stale notices are deleted per holon per tick. */
const PRUNE_PER_TICK = 20;

/** The user line a proactive post is filed under in the group's history. */
export const PROACTIVE_HISTORY_PROMPT =
  '(Nobody asked: you posted the next message in the group on your own.)';

/** Who asks to join, as the post names them. */
export interface ApplicantInfo {
  name: string;
  dna: JoinReadiness;
}

/** The core reads and writes the runner needs — injected so tests need no relays. */
export interface ProactiveOps {
  /** The bot's own pubkey, stamped on what it settles. */
  readonly botPubkey?: string;
  reminders(holon: string): Promise<Reminder[]>;
  saveReminder(reminder: Reminder): Promise<void>;
  quests(holon: string): Promise<Quest[]>;
  notices(holon: string): Promise<Map<string, ChatNotice>>;
  saveNotice(holon: string, notice: ChatNotice): Promise<void>;
  deleteNotice(holon: string, id: string): Promise<void>;
  /** Requests still waiting: not seated, not declined (core `listJoinRequests`). */
  joinRequests(holon: string): Promise<JoinRequest[]>;
  describeApplicant(
    holon: string,
    request: JoinRequest
  ): Promise<ApplicantInfo>;
}

/** Wire the ops to a real HoloSphere instance through `@holons/core`. */
export async function coreProactiveOps(
  hs: any,
  opts: { joinWindowMs?: number } = {}
): Promise<ProactiveOps> {
  const scheduler = await import('@holons/core/scheduler');
  const holons = await import('@holons/core/holons');
  return {
    botPubkey: String(hs.currentPubkey ?? '').toLowerCase() || undefined,
    reminders: holon => scheduler.listReminders(hs, holon),
    saveReminder: reminder => scheduler.saveReminder(hs, reminder),
    quests: async holon =>
      ((await hs.getAll(holon, 'quests')) ?? []) as Quest[],
    notices: holon => scheduler.listChatNotices(hs, holon),
    saveNotice: (holon, notice) => scheduler.saveChatNotice(hs, holon, notice),
    deleteNotice: (holon, id) => scheduler.deleteChatNotice(hs, holon, id),
    joinRequests: holon =>
      holons.listJoinRequests(hs, holon, {
        windowMs: opts.joinWindowMs ?? 1500,
      }),
    describeApplicant: async (_holon, request) => {
      const who = await holons.describeApplicant(hs, request);
      return { name: who.name, dna: who.dna };
    },
  };
}

export interface ProactiveRunnerOptions {
  bindings: { list(): Promise<ChatBinding[]> };
  ops: ProactiveOps;
  /** Post into a group; false when it could not (not a participant, offline). */
  send(chatId: string, reply: ChatReply): Promise<boolean>;
  /** Posts are filed in the group's history, so a reply to one has context. */
  histories?: Pick<GroupHistories, 'record'>;
  /** Poll interval; 0 (or less) = off. Default 60 s. */
  intervalMs?: number;
  /** Reminder grace (default 24 h). */
  reminderGraceMs?: number;
  /** Bold, in the transport's markup (WhatsApp `*x*`). */
  bold?: (text: string) => string;
  /** For the times in posts. */
  timeZone?: string;
  locale?: string;
  now?: () => number;
  log?: Log;
}

/** What one tick posted, for logs and tests. */
export interface TickReport {
  reminders: number;
  missed: number;
  starts: number;
  joins: number;
  failed: string[];
}

const READINESS: Record<JoinReadiness, string> = {
  acknowledged: 'Their request agrees to the current DNA of this holon.',
  outdated:
    'Their request agrees to an older version of this holon’s DNA, not the current one.',
  missing: 'Their request does not agree to this holon’s DNA.',
  'none-required': 'This holon asks no agreement to a DNA.',
  unknown: 'This holon’s DNA could not be read to check their request.',
};

const HEX64 = /^[0-9a-f]{64}$/i;

/** A quest participant as a post names them, or null for nobody nameable. */
function participantName(p: unknown): string | null {
  if (typeof p === 'string') {
    const s = p.trim();
    return !s ? null : HEX64.test(s) ? `${s.slice(0, 8)}…` : s;
  }
  if (!p || typeof p !== 'object') return null;
  const name = userName(p as Parameters<typeof userName>[0], {
    lastName: 'initial',
    idFallback: false,
    unknown: '',
  });
  return name.trim() || null;
}

export class ProactiveRunner {
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking: Promise<TickReport> | null = null;
  private readonly intervalMs: number;
  private readonly graceMs: number;
  private readonly bold: (t: string) => string;
  private readonly now: () => number;

  constructor(private readonly opts: ProactiveRunnerOptions) {
    this.intervalMs = opts.intervalMs ?? PROACTIVE_INTERVAL_MS;
    this.graceMs = opts.reminderGraceMs ?? DEFAULT_REMINDER_GRACE_MS;
    this.bold = opts.bold ?? (t => t);
    this.now = opts.now ?? Date.now;
  }

  get running(): boolean {
    return this.timer !== null;
  }

  /** Start polling (idempotent); the first tick runs at once. */
  start(): void {
    if (this.timer || this.intervalMs <= 0) {
      if (this.intervalMs <= 0)
        this.opts.log?.info('Proactive messages are off');
      return;
    }
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref?.();
    this.opts.log?.info('Proactive messages started', {
      intervalMs: this.intervalMs,
    });
    void this.tick();
  }

  /** Stop polling; a tick in flight finishes, none starts after. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** ServiceContainer hook. */
  shutdown(): void {
    this.stop();
  }

  /** One pass over every bound group. Never runs twice at once. */
  tick(): Promise<TickReport> {
    if (this.ticking) return this.ticking;
    this.ticking = this.run().finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  private async run(): Promise<TickReport> {
    const report: TickReport = {
      reminders: 0,
      missed: 0,
      starts: 0,
      joins: 0,
      failed: [],
    };
    let bindings: ChatBinding[] = [];
    try {
      bindings = await this.opts.bindings.list();
    } catch (err) {
      this.opts.log?.warn('Proactive: bindings unreadable', {
        error: String(err),
      });
      return report;
    }
    const byHolon = new Map<string, string[]>();
    for (const b of bindings) {
      const chats = byHolon.get(b.holonId) ?? [];
      if (!chats.includes(b.chatId)) chats.push(b.chatId);
      byHolon.set(b.holonId, chats);
    }
    for (const [holon, chats] of byHolon) {
      try {
        await this.holonTick(holon, chats, report);
      } catch (err) {
        report.failed.push(holon);
        this.opts.log?.warn('Proactive: holon skipped', {
          holon,
          error: String(err),
        });
      }
    }
    return report;
  }

  private async holonTick(
    holon: string,
    chats: string[],
    report: TickReport
  ): Promise<void> {
    const { ops } = this.opts;
    const now = this.now();
    // Reminders carry their own settled state: independent of the notices.
    try {
      await this.reminders(holon, chats, now, report);
    } catch (err) {
      report.failed.push(holon);
      this.opts.log?.warn('Proactive: reminders skipped', {
        holon,
        error: String(err),
      });
    }

    // Without the notices nothing can be said only once: say nothing.
    const notices = await ops.notices(holon);
    const lookback = Math.max(MIN_START_LOOKBACK_MS, 3 * this.intervalMs);
    const quests = await ops.quests(holon);
    for (const s of startingQuests(
      quests,
      new Date(now - lookback),
      new Date(now)
    )) {
      const id = startNoticeId(s.id, s.when);
      if (notices.has(id)) continue;
      const notice: ChatNotice = {
        id,
        kind: 'start',
        at: new Date(now).toISOString(),
        ref: s.id,
        when: s.when,
        ...(ops.botPubkey ? { by: ops.botPubkey } : {}),
      };
      await ops.saveNotice(holon, notice);
      notices.set(id, notice);
      if (
        await this.post(chats, {
          ...textReply(this.startText(s)),
          cardOf: s.id,
        })
      )
        report.starts++;
    }

    let requests: JoinRequest[] = [];
    try {
      requests = await ops.joinRequests(holon);
    } catch (err) {
      this.opts.log?.warn('Proactive: join requests unreadable', {
        holon,
        error: String(err),
      });
    }
    const nowSec = Math.floor(now / 1000);
    for (const request of requests) {
      const id = joinNoticeId(request.pubkey);
      const said = notices.get(id);
      if (
        joinAnnouncement(request, {
          announcedAsked: typeof said?.asked === 'number' ? said.asked : null,
          nowSec,
        }) !== 'announce'
      )
        continue;
      const who = await ops.describeApplicant(holon, request);
      const notice: ChatNotice = {
        id,
        kind: 'join',
        at: new Date(now).toISOString(),
        ref: request.pubkey.toLowerCase(),
        asked: request.at,
        ...(ops.botPubkey ? { by: ops.botPubkey } : {}),
      };
      await ops.saveNotice(holon, notice);
      notices.set(id, notice);
      if (await this.post(chats, textReply(this.joinText(request, who))))
        report.joins++;
    }

    for (const stale of staleNotices([...notices.values()], now).slice(
      0,
      PRUNE_PER_TICK
    )) {
      await ops.deleteNotice(holon, stale).catch(() => undefined);
    }
  }

  private async reminders(
    holon: string,
    chats: string[],
    now: number,
    report: TickReport
  ): Promise<void> {
    const { ops } = this.opts;
    const nowIso = new Date(now).toISOString();
    for (const reminder of await ops.reminders(holon)) {
      const verdict = reminderVerdict(reminder, nowIso, this.graceMs);
      if (verdict !== 'deliver' && verdict !== 'missed') continue;
      // A reminder aimed at another surface's channel is not ours to settle.
      const targets = reminder.channelId
        ? chats.filter(c => c === reminder.channelId)
        : chats;
      if (!targets.length) continue;
      const outcome = verdict === 'deliver' ? 'delivered' : 'missed';
      await ops.saveReminder(
        settleReminder(reminder, outcome, nowIso, ops.botPubkey)
      );
      if (outcome === 'missed') {
        report.missed++;
        continue;
      }
      if (
        await this.post(
          targets,
          textReply(`⏰ ${this.bold('Reminder:')} ${reminder.text}`)
        )
      )
        report.reminders++;
    }
  }

  private time(d: Date): string {
    try {
      return new Intl.DateTimeFormat(this.opts.locale ?? 'en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        ...(this.opts.timeZone ? { timeZone: this.opts.timeZone } : {}),
      }).format(d);
    } catch {
      return d.toISOString().slice(11, 16);
    }
  }

  private startText(s: StartingQuest): string {
    const what = s.kind === 'event' ? 'Event' : 'Task';
    const title = String(s.quest.title ?? '').trim() || 'Untitled';
    const people = (
      Array.isArray(s.quest.participants) ? s.quest.participants : []
    )
      .map(participantName)
      .filter((n): n is string => Boolean(n));
    return [
      `▶️ ${what} starting now: ${this.bold(title)} (${this.time(s.start)})`,
      ...(people.length ? [`With: ${people.join(', ')}`] : []),
      'Reply to this message to update it, e.g. “done”.',
    ].join('\n');
  }

  private joinText(request: JoinRequest, who: ApplicantInfo): string {
    return [
      `🔑 ${this.bold(who.name)} asks to join this holon (key ${request.pubkey.slice(0, 8)}…).`,
      READINESS[who.dna] ?? READINESS.unknown,
      'An admin can answer by telling me to approve or decline them.',
    ].join('\n');
  }

  /** Post into every target group; true when at least one took it. */
  private async post(chats: string[], reply: ChatReply): Promise<boolean> {
    let any = false;
    for (const chatId of chats) {
      let ok = false;
      try {
        ok = await this.opts.send(chatId, reply);
      } catch (err) {
        this.opts.log?.warn('Proactive: post failed', { error: String(err) });
      }
      if (!ok) continue;
      any = true;
      this.opts.histories?.record(chatId, PROACTIVE_HISTORY_PROMPT, reply.text);
    }
    return any;
  }
}
