// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  VIEW_EXTENSIONS_MODULE,
  viewAvailable,
  viewExtensionSpecs,
  viewExtensionsOf,
  viewExtensionsPlugin,
  viewExtensionsSource,
  viewLabel,
} from './views.js';

const load = async () => ({ default: {} });

describe('view extensions', () => {
  it('names none unless the deployment does', () => {
    expect(viewExtensionSpecs({})).toEqual([]);
    expect(viewExtensionSpecs({ HOLONS_VIEW_EXTENSIONS: ' ' })).toEqual([]);
    expect(
      viewExtensionSpecs({
        HOLONS_VIEW_EXTENSIONS: ' /abs/a.js, @x/y/view ,/abs/a.js,',
      })
    ).toEqual(['/abs/a.js', '@x/y/view']);
  });

  it('serves the named modules as one module, and an empty list when there are none', () => {
    expect(viewExtensionsSource([])).toBe('export const modules = [];\n');
    expect(viewExtensionsSource(['/abs/a "b".js', '@x/y'])).toBe(
      'import * as m0 from "/abs/a \\"b\\".js";\n' +
        'import * as m1 from "@x/y";\n' +
        'export const modules = [m0, m1];\n'
    );
    const plugin = viewExtensionsPlugin(['@x/y']);
    const id = plugin.resolveId(VIEW_EXTENSIONS_MODULE);
    expect(id).toBeTruthy();
    expect(plugin.resolveId('svelte')).toBeNull();
    expect(plugin.load(id!)).toContain('import * as m0 from "@x/y"');
    expect(plugin.load('svelte')).toBeNull();
  });

  it('keeps well-formed screens and drops the rest without throwing', () => {
    const brain = { id: 'brain', label: { en: 'Brain', it: 'Cervello' }, load };
    const views = viewExtensionsOf(
      [
        { view: brain },
        { views: [{ id: 'atlas', label: 'Atlas', load }, brain] },
        { view: { id: 'tasks', label: 'Mine', load } }, // the app's own
        { view: { id: 'Bad Id', label: 'x', load } },
        { view: { id: 'nolabel', label: ' ', load } },
        { view: { id: 'noload', label: 'x' } },
        { view: { id: 'badavail', label: 'x', load, available: true } },
        null,
        { other: 1 },
      ],
      ['tasks']
    );
    expect(views.map(v => v.id)).toEqual(['brain', 'atlas']);
  });

  it('names a screen in the language asked, English otherwise', () => {
    const view = { label: { en: 'Brain', it: 'Cervello' } };
    expect(viewLabel(view, 'it')).toBe('Cervello');
    expect(viewLabel(view, 'es')).toBe('Brain');
    expect(viewLabel({ label: 'Atlas' }, 'it')).toBe('Atlas');
    expect(viewLabel({ label: { it: 'Solo' } }, 'en')).toBe('Solo');
  });

  it('asks the extension whether a holon has the screen; a throw means no', async () => {
    const ctx = { holon: 'h1', holosphere: {} };
    expect(await viewAvailable({}, ctx)).toBe(true);
    expect(await viewAvailable({ available: c => c.holon === 'h1' }, ctx)).toBe(true);
    expect(await viewAvailable({ available: async () => false }, ctx)).toBe(false);
    expect(
      await viewAvailable(
        {
          available: () => {
            throw new Error('boom');
          },
        },
        ctx
      )
    ).toBe(false);
  });
});
