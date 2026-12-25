// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// From one spoken (or typed) request to the actions it asks for, in a single
// model call: what the model is told, which tools it may name, and how its
// answer is read. There is no conversation: the calls that come back are
// resolved and staged (`resolve.ts`, `stage.ts`) and the person accepts,
// edits or drops them. Whatever text the model writes is ignored.
//
// Pure: the surface supplies the context, its server makes the call.

import { ACTIONS, TASK_ACTIONS } from './catalogue.js';
import { toJsonSchema, type AgentToolShape } from './spec.js';

export interface IntentRecord {
  id: string;
  title: string;
}

export interface IntentTask extends IntentRecord {
  /** Local start, `YYYY-MM-DD` or `YYYY-MM-DD HH:MM`. */
  when?: string;
  event?: boolean;
  people?: string[];
}

export interface IntentItem extends IntentRecord {
  /** Who has it, when it is out. */
  out?: string;
}

/** What the speaker can see and may mean, gathered by the surface. */
export interface IntentContext {
  /** Local wall clock, `YYYY-MM-DDTHH:MM`, and its weekday in English. */
  now: string;
  weekday: string;
  speaker?: string;
  view?: string;
  views?: string[];
  tasks?: IntentTask[];
  members?: IntentRecord[];
  items?: IntentItem[];
  /** Partner holons a private task may be shared with. */
  holons?: string[];
  /** What the last proposal was about: the likeliest "it". */
  focus?: IntentRecord | null;
  /** The card open on screen. */
  open?: IntentRecord | null;
  /** Proposals still waiting for the person, one line each. */
  pending?: string[];
  /** The last requests, oldest first, with what each one proposed. */
  earlier?: string[];
}

/** One call the request asks for. */
export interface IntentCall {
  name: string;
  input: Record<string, unknown>;
}

export const NAVIGATE = 'navigate';
export const DISCARD = 'discard_proposal';

const TASK_NAMES = new Set(TASK_ACTIONS.map((a) => a.name));

/** A task action may also name several tasks, for the person to pick one. */
function withTaskIds(tool: AgentToolShape): AgentToolShape {
  const schema = tool.inputSchema as { properties: Record<string, unknown> };
  if (!TASK_NAMES.has(tool.name) || !('taskId' in schema.properties)) return tool;
  return {
    ...tool,
    inputSchema: {
      ...schema,
      properties: {
        ...schema.properties,
        taskIds: {
          type: 'array',
          items: { type: 'string' },
          description:
            'When the request fits several listed tasks equally well: the exact ids of those, in place of taskId. The person picks one.',
        },
      },
    },
  };
}

/** The holon is the one on screen; a model that names one only gets it wrong. */
function withoutHolon(tool: AgentToolShape): AgentToolShape {
  const schema = tool.inputSchema as { properties: Record<string, unknown> };
  const { holon: _holon, ...properties } = schema.properties;
  return { ...tool, inputSchema: { ...schema, properties } };
}

/** The actions of the shared catalogue, and the two that only touch the screen. */
export const INTENT_TOOLS: readonly AgentToolShape[] = [
  ...ACTIONS.map(toJsonSchema).map(withoutHolon).map(withTaskIds),
  {
    name: NAVIGATE,
    description:
      'Show another view of the app. For "show me…", "go to…", and for a question: open the view that answers it.',
    inputSchema: {
      type: 'object',
      properties: { view: { type: 'string', description: 'One of the listed views.' } },
      required: ['view'],
    },
  },
  {
    name: DISCARD,
    description: 'Drop a waiting proposal the person no longer wants ("never mind", "not that one").',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'The record the proposal is about. Omit to drop all of them.' },
      },
    },
  },
];

const SYSTEM = `You turn one spoken request into proposed changes to a community's shared board. The request comes from a push-to-talk button, like an intercom: one message in, no conversation.

Nothing you call is carried out. Each call adds a proposal to a panel where the person accepts, edits or drops it. Nobody reads or hears text you write, so answer with tool calls only, and never ask a question.

Make every call the request needs in this one answer, in the order they should happen. There is no second round.

Which call
- Something that needs doing ("we need to…", "someone should…", "tomorrow at nine we must…") is a new task, unless it is listed already.
- Something that has been done ("the van is washed") completes the listed task it matches.
- "I'm in", "sign me up" adds the speaker. "We need Anna on it" adds Anna.
- "Everything", "all of today's" means one call for each task that fits.
- A question or "show me" opens a view and proposes nothing.
- Speech that asks for nothing (chatter, thanks, noise, half a sentence) gets no call at all. The same goes for "yes", "ok" or "apply it": only the person's touch accepts a proposal. And the same for a request no tool can carry out, such as deleting a task: never stand in a different change for it.

Which record
- Copy ids exactly from the lists. The request may be in another language than the title, and speech recognition mishears: match by meaning and by sound.
- If the words fit several listed tasks ("the cleaning" when two are about cleaning), pass taskIds with all of them, even when one seems likelier: a tap settles it, a wrong guess costs more. If none fits, pass taskRef with the words that were said.
- A task created in this same answer has no id: refer to it with taskRef set to its exact title.
- "It", "this one", "that" means the focus, then the open card: leave out taskId, taskIds and taskRef.
- Name people in user.name as they were said, without choosing between two people who share a name. Leave out user for the speaker.

Following up
- Waiting proposals can be corrected: a new call on the same task replaces the earlier value ("actually three" changes only the time). "Anna instead" removes the person who was proposed and adds Anna.

Values
- Dates and times are local. Pass only what was said: a time without a date keeps the task's day. Weekdays mean the next one to come.
- Write a new title short, as an action, in the speaker's language, without the date, the time or the people.`;

const line = (parts: Array<string | undefined | false>): string => parts.filter(Boolean).join(' | ');

function section(title: string, rows: string[] | undefined): string {
  return rows?.length ? `${title}\n${rows.join('\n')}` : '';
}

/** The two halves of the prompt: the stable instructions, and this request. */
export function buildIntentPrompt(utterance: string, ctx: IntentContext): { system: string; user: string } {
  const named = (r: IntentRecord) => `${r.id} | ${r.title}`;
  const user = [
    `Now: ${ctx.weekday} ${ctx.now} (local).` +
      (ctx.speaker ? ` Speaker: ${ctx.speaker}.` : '') +
      (ctx.view ? ` View on screen: ${ctx.view}.` : ''),
    ctx.views?.length ? `Views: ${ctx.views.join(', ')}` : '',
    section(
      'Tasks and events (id | title | when | people)',
      ctx.tasks?.map((t) => line([t.id, t.title, t.event && 'event', t.when, t.people?.length ? t.people.join(', ') : ''])),
    ),
    section('Library (id | name)', ctx.items?.map((i) => line([i.id, i.title, i.out && `out: ${i.out}`]))),
    section('People (id | name)', ctx.members?.map(named)),
    ctx.holons?.length ? `Partner holons: ${ctx.holons.join(', ')}` : '',
    ctx.focus ? `Focus: ${named(ctx.focus)}` : '',
    ctx.open ? `Open card: ${named(ctx.open)}` : '',
    section('Earlier requests', ctx.earlier),
    section('Waiting proposals', ctx.pending),
    `Request: "${utterance}"`,
  ]
    .filter(Boolean)
    .join('\n\n');
  return { system: SYSTEM, user };
}

/** Limits on what a client may put in the prompt. */
export const INTENT_LIMITS = { utterance: 2000, tasks: 150, items: 150, members: 150, short: 20, text: 160 } as const;

const text = (v: unknown, max: number = INTENT_LIMITS.text): string =>
  typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim().slice(0, max) : '';

const texts = (v: unknown, max: number, each?: number): string[] =>
  (Array.isArray(v) ? v : []).slice(0, max).map((x) => text(x, each)).filter(Boolean);

function record(v: unknown): IntentRecord | null {
  const r = (v ?? {}) as Record<string, unknown>;
  const id = text(r.id);
  const title = text(r.title);
  return id && title ? { id, title } : null;
}

function records<T extends IntentRecord>(v: unknown, max: number, more: (r: Record<string, unknown>) => Omit<T, keyof IntentRecord>): T[] {
  return (Array.isArray(v) ? v : []).slice(0, max).flatMap((x) => {
    const base = record(x);
    return base ? [{ ...base, ...more(x as Record<string, unknown>) } as T] : [];
  });
}

/** The context a client sent, cut to shape: it goes into a prompt. */
export function sanitizeIntentContext(raw: unknown): IntentContext {
  const c = (raw ?? {}) as Record<string, unknown>;
  const L = INTENT_LIMITS;
  return {
    now: text(c.now, 16),
    weekday: text(c.weekday, 12),
    speaker: text(c.speaker) || undefined,
    view: text(c.view) || undefined,
    views: texts(c.views, L.short),
    tasks: records<IntentTask>(c.tasks, L.tasks, (r) => ({
      when: text(r.when, 40) || undefined,
      event: r.event === true || undefined,
      people: texts(r.people, L.short),
    })),
    items: records<IntentItem>(c.items, L.items, (r) => ({ out: text(r.out) || undefined })),
    members: records<IntentRecord>(c.members, L.members, () => ({})),
    holons: texts(c.holons, L.short),
    focus: record(c.focus),
    open: record(c.open),
    pending: texts(c.pending, L.short, 400),
    earlier: texts(c.earlier, 6, 400),
  };
}

/** The calls in a model's answer that name a tool it was given. */
export function readIntentCalls(blocks: ReadonlyArray<{ type: string; name?: string; input?: unknown }>): IntentCall[] {
  const known = new Set(INTENT_TOOLS.map((t) => t.name));
  return blocks.flatMap((b) =>
    b.type === 'tool_use' && b.name && known.has(b.name)
      ? [{ name: b.name, input: (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown> }]
      : [],
  );
}
