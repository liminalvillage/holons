// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { chatMemberSubject, createSecretCustody } from '@holons/core/auth';
import { chatKeys } from './keys.js';

const SECRET = 'a-sufficiently-long-derivation-secret';

describe('chatKeys', () => {
  it('gives the custody key of each participant, per surface', async () => {
    const keys = (await chatKeys('whatsapp', {
      NOSTR_DERIVATION_SECRET: SECRET,
    }))!;
    const custody = createSecretCustody({ secret: SECRET });
    expect(keys.memberPubkey(' 12345@lid ')).toBe(
      custody.deriveKeySync!(chatMemberSubject('whatsapp', '12345@lid'))
        .publicKey
    );
    const signal = (await chatKeys('signal', {
      NOSTR_DERIVATION_SECRET: SECRET,
    }))!;
    expect(signal.memberPubkey('12345@lid')).not.toBe(
      keys.memberPubkey('12345@lid')
    );
  });

  it('shares one link-code key across the chat bots of a deployment', async () => {
    const wa = (await chatKeys('whatsapp', {
      NOSTR_DERIVATION_SECRET: SECRET,
    }))!;
    const sg = (await chatKeys('signal', { NOSTR_DERIVATION_SECRET: SECRET }))!;
    expect(wa.linkSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(sg.linkSecret).toBe(wa.linkSecret);
    // Never the secret itself.
    expect(wa.linkSecret).not.toContain(SECRET);
  });

  it('is null without a custody, and refuses signer custody', async () => {
    expect(await chatKeys('whatsapp', {})).toBeNull();
    await expect(chatKeys('signal', { KEY_CUSTODY: 'signer' })).rejects.toThrow(
      /signer/
    );
  });
});
