// SPDX-License-Identifier: AGPL-3.0-or-later
// The Holons mark, as in apps/web/static/favicon.svg: two rings, each whole
// and part of the pair. For the store icon the shared lens between them is
// lit (indigo → teal, the dashboard's primary and value-flow colours).
//
//   mark({ size, bg, ring, lens })   → SVG string
export function mark({
  size = 1024,
  bg = true,
  ring = "#ffffff",
  lens = true,
  grey = false,
  scale = 0.6,
} = {}) {
  const s = (size * scale) / 18; // the pair spans 18 units of the 24-unit favicon
  const ox = size / 2 - 12 * s,
    oy = size / 2 - 12 * s;
  const sw = 1.55;
  const g1 = grey ? ["#d9d9d9", "#9a9a9a"] : ["#818cf8", "#2dd4bf"];
  const bgFill = `<radialGradient id="bg" cx="50%" cy="38%" r="78%"><stop offset="0" stop-color="#2b3a55"/><stop offset=".55" stop-color="#172033"/><stop offset="1" stop-color="#0b1120"/></radialGradient>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
<defs>${bgFill}
<linearGradient id="lens" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${g1[0]}"/><stop offset="1" stop-color="${g1[1]}"/></linearGradient>
<filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="${size * 0.018}" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
</defs>
${bg ? `<rect width="${size}" height="${size}" fill="url(#bg)"/>` : ""}
<g transform="translate(${ox.toFixed(2)} ${oy.toFixed(2)}) scale(${s.toFixed(4)})">
${lens ? `<path d="M12 6.804 A6 6 0 0 1 12 17.196 A6 6 0 0 1 12 6.804 Z" fill="url(#lens)" opacity=".95"/>` : ""}
<g fill="none" stroke="${ring}" stroke-width="${sw}">
<circle cx="9" cy="12" r="6"/><circle cx="15" cy="12" r="6"/></g>
</g></svg>`;
}
