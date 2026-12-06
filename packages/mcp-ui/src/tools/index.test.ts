// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { domainFileMissing } from './index.js';

describe('domainFileMissing', () => {
  const err = (message: string, code = 'ERR_MODULE_NOT_FOUND') => Object.assign(new Error(message), { code });

  it('is true only when the domain file itself is absent', () => {
    expect(domainFileMissing(err("Cannot find module '/app/dist/tools/shifts.js' imported from /app/dist/tools/index.js"), 'shifts')).toBe(true);
    expect(domainFileMissing(err('Failed to load url ./shifts.js (resolved id: ./shifts.js)', ''), 'shifts')).toBe(true);
  });

  it('is false when the file is there and what it imports is missing', () => {
    expect(domainFileMissing(err("Cannot find module '@holons/core/schemas/x.json' imported from '/app/src/tools/dna.ts'."), 'dna')).toBe(false);
    expect(domainFileMissing(err("The requested module '@holons/core/tasks' does not provide an export named 'logTime'", ''), 'tasks')).toBe(false);
    expect(domainFileMissing(new SyntaxError('Unexpected token'), 'tasks')).toBe(false);
  });
});
