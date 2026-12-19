// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseSiteOptions, readAgentKey } from './cli-options.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

describe('holons-site options', () => {
  it('takes the namespace from --app over HOLONS_APP', () => {
    expect(parseSiteOptions(['--holon', 'h', '--app', 'Mine'], { HOLONS_APP: 'Env' })).toMatchObject({ holon: 'h', appName: 'Mine' });
    expect(parseSiteOptions(['--holon', 'h'], { HOLONS_APP: 'Env' })).toMatchObject({ appName: 'Env' });
    expect(parseSiteOptions(['--holon', 'h'], {})).not.toHaveProperty('appName');
  });

  it('says in one line what is wrong', () => {
    expect(parseSiteOptions([], {})).toBe('--holon is required');
    expect(parseSiteOptions(['--holon', 'h', '--port', '99999'], {})).toMatch(/^--port must be a whole number from 1 to 65535/);
    expect(parseSiteOptions(['--holon', 'h', '--desk-port', 'x'], {})).toMatch(/^--desk-port/);
    expect(parseSiteOptions(['--holon', 'h', '--nope'], {})).toMatch(/nope/);
  });

  it('reads the agent key before anything listens', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'site-key-'));
    dirs.push(dir);
    await writeFile(join(dir, 'bad'), 'garbage\n');
    await writeFile(join(dir, 'good'), `${'ab'.repeat(32)}\n`);
    expect(await readAgentKey(join(dir, 'bad'), {})).toEqual({ error: `key file ${join(dir, 'bad')}: not an nsec or hex key` });
    expect(await readAgentKey(join(dir, 'missing'), {})).toEqual({ error: `key file ${join(dir, 'missing')}: not found` });
    expect(await readAgentKey(join(dir, 'good'), {})).toEqual({ secret: 'ab'.repeat(32) });
    expect(await readAgentKey(undefined, {})).toEqual({ secret: null });
  });
});
