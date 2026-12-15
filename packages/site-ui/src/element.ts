// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// <holon-site src="https://the-site.example" show="programme,needs"></holon-site>
// puts a holon's sections inside any page, in the page's own styles: the
// headings and dates follow the page's `lang` (English or Italian), the
// markup is plain headings and lists with `hs-…` class names to hook on to.
// `src` defaults to where this script came from. The HTML is the holon
// service's own, every text in it escaped there.

export const ELEMENT_JS = `(() => {
  const home = new URL('.', document.currentScript ? document.currentScript.src : location.href).href;
  class HolonSite extends HTMLElement {
    static observedAttributes = ['src', 'show'];
    connectedCallback() { this.load(); this.timer = setInterval(() => this.load(), 60000); }
    disconnectedCallback() { clearInterval(this.timer); }
    attributeChangedCallback() { if (this.isConnected) this.load(); }
    async load() {
      const src = this.getAttribute('src') || home;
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
