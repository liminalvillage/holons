// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import {
  ANSWER_WINDOW_MS,
  FOLLOW_WINDOW_MS,
  GroupAttention,
  assistantNames,
  chatAttention,
  judgePrompt,
  namesAssistant,
} from './addressing.js';

describe('assistantNames', () => {
  it('derives the plain names from a bot username and configured names', () => {
    expect(assistantNames('Holons', '@HolonsBot')).toEqual([
      'holons',
      'holonsbot',
    ]);
    expect(assistantNames('Hubs_Network_bot')).toEqual([
      'hubs_network_bot',
      'hubs_network',
      'hubs network',
    ]);
    expect(assistantNames('Elinor, Al')).toEqual(['elinor']);
  });
});

describe('namesAssistant', () => {
  const names = ['holons', 'hubs network'];
  it('matches a whole word, case and accents aside', () => {
    expect(namesAssistant('Holons, what is left?', names)).toBe(true);
    expect(namesAssistant('ciao HOLONS', names)).toBe(true);
    expect(namesAssistant('ask hubs network', names)).toBe(true);
    expect(namesAssistant('the holonsphere', names)).toBe(false);
    expect(namesAssistant('', names)).toBe(false);
  });
});

describe('GroupAttention', () => {
  const setup = (judge = vi.fn(async () => true)) => {
    const now = { t: 0 };
    const a = new GroupAttention({
      names: ['holons'],
      judge,
      now: () => now.t,
    });
    return { a, now, judge };
  };

  it('plain talk is no; naming the assistant is maybe', () => {
    const { a } = setup();
    expect(a.attention('g', ['bo'], 'see you tomorrow')).toBe('no');
    expect(a.attention('g', ['bo'], 'holons, add bread')).toBe('maybe');
  });

  it('after it spoke: maybe for a while; the asked member answering is sure', () => {
    const { a, now } = setup();
    a.spoke('g', ['bo'], 'Added. Anything else?');
    expect(a.attention('g', ['bo'], 'no thanks')).toBe('sure');
    expect(a.attention('g', ['ada'], 'and milk')).toBe('maybe');
    now.t = FOLLOW_WINDOW_MS;
    expect(a.attention('g', ['ada'], 'and milk')).toBe('no');
    expect(a.attention('g', ['bo'], 'yes')).toBe('sure');
    now.t = ANSWER_WINDOW_MS;
    expect(a.attention('g', ['bo'], 'yes')).toBe('no');
  });

  it('a statement opens the follow window but expects no answer', () => {
    const { a } = setup();
    a.spoke('g', ['bo'], 'Added bread.');
    expect(a.expectsAnswer('g', ['bo'])).toBe(false);
    expect(a.attention('g', ['bo'], 'and milk')).toBe('maybe');
    a.reset('g');
    expect(a.attention('g', ['bo'], 'and milk')).toBe('no');
  });

  it('decide: the judge sees the exchange; a failing judge means silence', async () => {
    const { a, judge } = setup();
    a.spoke('g', ['bo'], 'Added bread.', { toName: 'Bo' });
    expect(
      await a.decide('g', {
        text: 'and milk',
        from: 'Bo',
        senderIds: ['bo'],
        recent: [],
      })
    ).toBe(true);
    expect(judge.mock.calls[0][0]).toMatchObject({
      reason: 'following',
      lastReply: { text: 'Added bread.', to: 'Bo' },
      from: 'Bo',
      text: 'and milk',
    });
    const failing = new GroupAttention({
      names: ['holons'],
      judge: async () => {
        throw new Error('down');
      },
    });
    expect(
      await failing.decide('g', { text: 'holons?', senderIds: [], recent: [] })
    ).toBe(false);
    const none = new GroupAttention({ names: ['holons'] });
    expect(
      await none.decide('g', { text: 'holons?', senderIds: [], recent: [] })
    ).toBe(false);
  });
});

describe('judgePrompt', () => {
  it('carries the recent talk, the last reply and the new message', () => {
    const p = judgePrompt({
      names: ['holons'],
      reason: 'named',
      recent: [{ from: 'Ada', text: 'gate broken', at: 0 }],
      lastReply: { text: 'Added a task.', to: 'Bo' },
      from: 'Bo',
      text: 'holons thanks',
    });
    expect(p).toContain('- Ada: gate broken');
    expect(p).toContain('The assistant last said (to Bo): Added a task.');
    expect(p).toContain('LATEST message, from Bo: holons thanks');
    expect(p).toContain('speaking TO the assistant');
  });
});

describe('chatAttention', () => {
  it('no key or CHAT_FOLLOW=off: names only, no judge', () => {
    expect(chatAttention({}, 'HolonsBot')).toEqual({
      names: ['holons', 'holonsbot'],
      judge: null,
    });
    expect(
      chatAttention({ ANTHROPIC_API_KEY: 'k', CHAT_FOLLOW: 'off' }).judge
    ).toBeNull();
    expect(typeof chatAttention({ ANTHROPIC_API_KEY: 'k' }).judge).toBe(
      'function'
    );
  });
});
