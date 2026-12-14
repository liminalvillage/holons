// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { sniffImageType } from '@holons/core/media';
import {
  calendarSvg,
  fit,
  formatWhen,
  rolesSvg,
  svgToPng,
  taskBoardSvg,
  xml,
} from './boards.js';

describe('rendered boards', () => {
  it('escapes and fits text', () => {
    expect(xml('<b> & "x"')).toBe('&lt;b&gt; &amp; &quot;x&quot;');
    expect(fit('abcdef', 4)).toBe('abc…');
    expect(formatWhen('2026-11-30T18:00')).toMatch(/30 Nov · 18:00/);
  });

  it('draws the rows it is given, safely', () => {
    const svg = taskBoardSvg('Garden <3', {
      rows: [
        {
          id: '1',
          title: 'Fix <the> gate',
          status: 'ongoing',
          people: ['Ada'],
          kind: 'task',
        },
      ],
      more: 2,
    });
    expect(svg).toContain('Fix &lt;the&gt; gate');
    expect(svg).toContain('GARDEN &lt;3');
    expect(svg).toContain('+2 more');
    expect(calendarSvg('G', 7, { rows: [], more: 0 })).toContain(
      'Nothing planned.'
    );
    expect(
      rolesSvg('G', {
        rows: [{ id: 'r', title: 'Cook', holders: [] }],
        more: 0,
      })
    ).toContain('Nobody holds it yet');
  });

  it('speaks the holon language and draws the light theme', () => {
    const svg = taskBoardSvg(
      'Orto',
      {
        rows: [
          {
            id: '1',
            title: 'Potare',
            status: 'ongoing',
            people: [],
            kind: 'task',
          },
        ],
        more: 0,
      },
      { language: 'it', theme: 'light' }
    );
    expect(svg).toContain('>Compiti<');
    expect(svg).toContain('1 aperti');
    expect(svg).toContain('ancora nessuno');
    expect(svg).toContain('#ffffff');
    expect(rolesSvg('G', { rows: [], more: 0 }, { language: 'de' })).toContain(
      'Noch keine Rollen.'
    );
  });

  it('rasterises to a small PNG with resvg', async () => {
    const png = await svgToPng(
      taskBoardSvg('Garden', {
        rows: [
          {
            id: '1',
            title: 'Fix the gate',
            status: 'ongoing',
            people: [],
            kind: 'task',
          },
        ],
        more: 0,
      })
    );
    expect(sniffImageType(png)).toBe('image/png');
    expect(png.length).toBeLessThan(400_000);
  });
});
