// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Migration from derived custody: every existing subject's key is computed
// ONCE from NOSTR_DERIVATION_SECRET with the FROZEN derivation messages
// (`telegram:<id>`, `holons-identity-v1:email:<addr>`,
// `holons-identity-v1:oidc:<iss|sub>`) and stored sealed, so every npub stays
// identical. Afterwards the derivation secret is not needed at runtime.

import { parseSignerSubjectId, type KeyCustody } from '@holons/core/auth';
import type { SignerService } from './service.js';

export interface ImportReport {
  imported: string[];
  unchanged: string[];
  /** Subjects already holding a DIFFERENT key (rotated or random): left alone. */
  conflict: string[];
  failed: { subject: string; error: string }[];
}

/** Parse a subjects file: one subject id per line; `#` comments and blanks ignored. */
export function parseSubjectList(text: string): string[] {
  const out = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (line) out.add(line);
  }
  return [...out];
}

/** Import each subject's derived key. Pure with respect to its inputs; logs nothing secret. */
export async function importDerivedSubjects(
  service: SignerService,
  derivation: KeyCustody,
  subjects: readonly string[],
): Promise<ImportReport> {
  const report: ImportReport = { imported: [], unchanged: [], conflict: [], failed: [] };
  for (const subject of subjects) {
    const parsed = parseSignerSubjectId(subject);
    if (!parsed) {
      report.failed.push({ subject, error: 'not a custodial subject id (telegram:/email:/oidc:)' });
      continue;
    }
    try {
      const key = await derivation.deriveKey(parsed);
      const r = await service.importSubject(subject, key.privateKey);
      report[r.status].push(subject);
    } catch (e) {
      report.failed.push({ subject, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return report;
}
