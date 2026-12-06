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

  it("signs as the participant: the signer's pubkey is memberPubkey, distinct per participant", async () => {
    const keys = (await chatKeys('whatsapp', {
      NOSTR_DERIVATION_SECRET: SECRET,
    }))!;
    const ada = keys.memberSigner('111@lid');
    const bea = keys.memberSigner('222@lid');
    expect(ada.pubkey).toBe(keys.memberPubkey('111@lid'));
    expect(bea.pubkey).toBe(keys.memberPubkey('222@lid'));
    expect(ada.pubkey).not.toBe(bea.pubkey);
    const ev = ada.sign({ kind: 31925, created_at: 1, tags: [], content: '' });
    expect(ev.pubkey).toBe(ada.pubkey);
    // The signer exposes no secret.
    expect(Object.keys(ada).sort()).toEqual(['pubkey', 'sign']);
    expect(JSON.stringify(ada)).not.toMatch(/[0-9a-f]{64}.*[0-9a-f]{64}/);
  });

  it('finds the signer of a pubkey it derived, and nothing for one it did not', async () => {
    const keys = (await chatKeys('signal', {
      NOSTR_DERIVATION_SECRET: SECRET,
    }))!;
    const pk = keys.memberPubkey('ABC-uuid');
    expect(keys.signerForPubkey(pk)?.pubkey).toBe(pk);
    expect(keys.signerForPubkey(pk.toUpperCase())?.pubkey).toBe(pk);
    expect(keys.signerForPubkey('f'.repeat(64))).toBeNull();
    expect(keys.signerForPubkey('pseudonymous-id')).toBeNull();
  });

  it('is null without a custody, and refuses signer custody', async () => {
    expect(await chatKeys('whatsapp', {})).toBeNull();
    await expect(chatKeys('signal', { KEY_CUSTODY: 'signer' })).rejects.toThrow(
      /signer/
    );
  });
});
