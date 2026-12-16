// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest';
import { ELEMENT_JS } from './element.js';

/** Runs the element's script in a page that has these scripts, and connects one element. */
async function connect(scripts: Array<{ src: string }>, src: string | null = null) {
  const page = { src };
  const timers = { started: 0, stopped: 0 };
  const fetch = vi.fn(async () => new Response('<section></section>'));
  const warn = vi.fn();
  let Element: any;
  class HTMLElement {
    isConnected = true;
    innerHTML = '';
    getAttribute(name: string) { return name === 'src' ? page.src : null; }
    closest() { return null; }
  }
  const document = { currentScript: null, scripts, documentElement: { getAttribute: () => 'en' } };
  const customElements = { get: () => undefined, define: (_: string, c: unknown) => void (Element = c) };
  new Function('document', 'customElements', 'HTMLElement', 'fetch', 'console', 'setInterval', 'clearInterval', ELEMENT_JS)(
    document, customElements, HTMLElement, fetch, { warn }, () => ++timers.started, () => void timers.stopped++,
  );
  const el = new Element();
  el.connectedCallback();
  await new Promise((r) => setTimeout(r, 0));
  return { fetch, warn, el, page, timers };
}

describe('<holon-site>', () => {
  it('finds its own script by name when the page loads it as a module', async () => {
    const { fetch } = await connect([{ src: 'http://host.test/app.js' }, { src: 'http://a.test/s/h/holon-site.js' }]);
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toMatch(/^http:\/\/a\.test\/s\/h\/fragment/);
  });

  it('asks for src, and never reads the host page, when it cannot find itself', async () => {
    const { fetch, warn } = await connect([{ src: 'http://host.test/bundle.js' }]);
    expect(fetch).not.toHaveBeenCalled();
    expect(warn.mock.calls[0][0]).toMatch(/needs src=/);
    const given = await connect([], 'http://b.test/s/h');
    expect(String((given.fetch.mock.calls[0] as unknown[])[0])).toMatch(/^http:\/\/b\.test\/s\/h\/fragment/);
  });

  it('starts to refresh again when src is given after it gave up', async () => {
    const { fetch, el, page, timers } = await connect([]);
    expect(timers).toEqual({ started: 1, stopped: 1 });
    page.src = 'http://b.test/s/h';
    el.attributeChangedCallback();
    await new Promise((r) => setTimeout(r, 0));
    expect(timers.started).toBe(2);
    expect(fetch).toHaveBeenCalledTimes(1);
    el.attributeChangedCallback();
    expect(timers.started).toBe(2);
  });
});
