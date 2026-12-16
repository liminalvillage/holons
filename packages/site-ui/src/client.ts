// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// holons.js: a holon's site as data, kept up to date, for a website that
// draws it its own way. <holon-site> brings ready markup; this brings the
// same view model as /holon.json (`@holons/core/site` HolonSite).
//
//   <script src="https://hubs.network/s/<holon>/holons.js"></script>
//   <script>
//     Holons.site().subscribe((site) => draw(site));   // now, and on every change
//   </script>
//
// `Holons.site(src)` takes a site's address; with none it is the site this
// script came from. One watch per site, however many subscribe: it asks
// every `every` seconds (default 60, at least 10) while someone listens and
// the tab is visible, and once more when the tab comes back. A change is
// what differs once `read` (the time of the read) is left out; the browser's
// cache revalidates with the ETag, so an unchanged site costs a 304.
// When a read fails, subscribers keep what they had.

import { HOLON_SITE_SCHEMA } from '@holons/core/site';

export const HOLONS_JS = `(() => {
  const SCHEMA = ${HOLON_SITE_SCHEMA};
  const own = (document.currentScript && document.currentScript.src) || ([...document.scripts].reverse().find((s) => /\\/holons\\.js(\\?|$)/.test(s.src || '')) || {}).src;
  const home = own ? new URL('.', own).href : null;
  const watches = new Map();
  const sig = (s) => JSON.stringify(Object.assign({}, s, { read: undefined }));
  let warnedSchema = false;

  function watch(base, every) {
    let data = null, last = '', timer = null, reading = null, failing = false;
    const listeners = new Set();
    const tell = (fn) => { try { fn(data); } catch (err) { console.error('Holons: a subscriber failed', err); } };
    const refresh = () => reading || (reading = fetch(new URL('holon.json', base), { cache: 'no-cache' })
      .then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then((next) => {
        failing = false;
        if (next && next.schema !== SCHEMA && !warnedSchema) {
          warnedSchema = true;
          console.warn('Holons: this site speaks schema ' + next.schema + ', this script ' + SCHEMA + '; load holons.js from the site to match');
        }
        const now = sig(next);
        if (now !== last) { last = now; data = next; listeners.forEach(tell); }
        return data;
      }, (err) => {
        if (!failing) console.warn('Holons: could not read', base, err);
        failing = true;
        if (data) return data;
        throw err;
      })
      .finally(() => { reading = null; }));
    const tick = () => { if (!document.hidden) refresh().catch(() => {}); };
    const start = () => { if (!timer) timer = setInterval(tick, every * 1000); };
    const stop = () => { clearInterval(timer); timer = null; };
    const w = {
      src: base,
      get: () => (data ? Promise.resolve(data) : refresh()),
      refresh,
      subscribe(fn) {
        if (typeof fn !== 'function') throw new TypeError('Holons: subscribe takes a function');
        listeners.add(fn);
        if (data) tell(fn);
        else refresh().catch(() => {});
        start();
        return () => { listeners.delete(fn); if (!listeners.size) stop(); };
      },
      wake: () => { if (listeners.size) tick(); },
    };
    return w;
  }

  function site(src, opts) {
    const given = src || home;
    if (!given) throw new Error('Holons.site needs the site address, like Holons.site("https://hubs.network/s/<holon>"), when holons.js is bundled or loaded as a module');
    const base = new URL(given.endsWith('/') ? given : given + '/', location.href).href;
    const every = Math.max(10, Number(opts && opts.every) || 60);
    if (!watches.has(base)) watches.set(base, watch(base, every));
    return watches.get(base);
  }

  document.addEventListener('visibilitychange', () => { if (!document.hidden) watches.forEach((w) => w.wake()); });
  window.Holons = Object.freeze({ site, schema: SCHEMA });
})();
`;
