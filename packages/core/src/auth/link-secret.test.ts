// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { chatLinkSecret, CHAT_LINK_CODE_CONTEXT, custodyFromEnv } from './index.js';

describe('chatLinkSecret', () => {
  it('is the custody wrapping key for the frozen context, as hex, the same on every bot', async () => {
    const a = custodyFromEnv({ NOSTR_DERIVATION_SECRET: 'shared-secret' })!;
    const b = custodyFromEnv({ NOSTR_DERIVATION_SECRET: 'shared-secret' })!;
    const s = await chatLinkSecret(a);
    expect(s).toMatch(/^[0-9a-f]{64}$/);
    expect(await chatLinkSecret(b)).toBe(s);
    const raw = await a.wrappingKey(CHAT_LINK_CODE_CONTEXT);
    expect(Buffer.from(raw).toString('hex')).toBe(s);
    const other = custodyFromEnv({ NOSTR_DERIVATION_SECRET: 'another-secret' })!;
    expect(await chatLinkSecret(other)).not.toBe(s);
  });
});
