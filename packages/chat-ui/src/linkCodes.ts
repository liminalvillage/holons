// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Where one-time cross-app link codes live: holosphere, in one namespace
 * every chat transport shares (`__chatlinks__`), so a code issued by the
 * WhatsApp bot can be redeemed by the Signal bot (another process). Only the
 * keyed hash of a code is stored; the rules are `@holons/core/sandbox`'s.
 */
import {
  LINK_CODES_LENS,
  LINK_CODES_NAMESPACE,
  isLinkCodeRecord,
  type LinkCodeRecord,
} from '@holons/core/sandbox';
import type { HoloStore, Log } from './types.js';

export interface LinkCodeStore {
  get(id: string): Promise<LinkCodeRecord | null>;
  put(record: LinkCodeRecord): Promise<void>;
}

export class HolosphereLinkCodes implements LinkCodeStore {
  constructor(
    private readonly holosphere: HoloStore,
    private readonly log?: Log
  ) {}

  async get(id: string): Promise<LinkCodeRecord | null> {
    try {
      const record = await this.holosphere.get(
        LINK_CODES_NAMESPACE,
        LINK_CODES_LENS,
        id
      );
      return isLinkCodeRecord(record) && record.id === id ? record : null;
    } catch (err) {
      this.log?.warn('Failed to read a link code', { error: String(err) });
      return null;
    }
  }

  async put(record: LinkCodeRecord): Promise<void> {
    if (!isLinkCodeRecord(record)) throw new Error('invalid link code record');
    await this.holosphere.put(LINK_CODES_NAMESPACE, LINK_CODES_LENS, record);
  }
}
