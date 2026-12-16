// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// <holon-site src="https://the-site.example" show="programme,needs"></holon-site>
// puts a holon's sections inside any page, in the page's own styles: the
// headings and dates follow the page's `lang` (English or Italian), the
// markup is plain headings and lists with `hs-…` class names to hook on to.
// `src` defaults to where this script came from: its own <script> tag,
// found by name when the page loads it as a module or in a bundle. When
// it cannot be found, `src` is needed. The HTML is the holon service's
// own, every text in it escaped there.

export const ELEMENT_JS = `(() => {
  const own = (document.currentScript && document.currentScript.src) || ([...document.scripts].reverse().find((s) => /\\/holon-site\\.js(\\?|$)/.test(s.src || '')) || {}).src;
  const home = own ? new URL('.', own).href : null;
  let warned = false;
  class HolonSite extends HTMLElement {
    static observedAttributes = ['src', 'show'];
    connectedCallback() { this.poll(); this.load(); }
    disconnectedCallback() { clearInterval(this.timer); this.timer = null; }
    attributeChangedCallback() { if (this.isConnected) { this.poll(); this.load(); } }
    poll() { if (!this.timer) this.timer = setInterval(() => this.load(), 60000); }
    async load() {
      const src = this.getAttribute('src') || home;
      if (!src) {
        if (!warned) console.warn('<holon-site> needs src="https://the-site" when loaded as a module or in a bundle');
        warned = true;
        clearInterval(this.timer);
        this.timer = null;
        return;
      }
      const url = new URL('fragment', src.endsWith('/') ? src : src + '/');
      const show = this.getAttribute('show');
      if (show) url.searchParams.set('show', show);
      const lang = (this.closest('[lang]') || document.documentElement).getAttribute('lang');
      if (lang) url.searchParams.set('lang', lang);
      const turn = this.turn = (this.turn || 0) + 1;
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(String(res.status));
        const html = await res.text();
        if (turn === this.turn && html !== this.html) { this.html = html; this.innerHTML = html; }
      } catch (err) {
        // What the page already shows (an earlier answer, or its own fallback) stays.
        console.warn('<holon-site> could not load', url.href, err);
      }
    }
  }
  if (!customElements.get('holon-site')) customElements.define('holon-site', HolonSite);
})();
`;
