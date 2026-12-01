// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Hubs Network mark, taken from the kiosk's own icon
// (apps/kiosk/static/icon-512.svg): two interlocking circles — two hubs
// that federate — in paper on teal. Drawn full-bleed here: the stores round
// the corners themselves.
const TEAL = "#0e6b66",
  TEAL_DEEP = "#0a4f4a",
  PAPER = "#f7f4ec";

/**
 * variant: 'light' (teal tile, paper rings — the App Store icon),
 * 'dark' (no tile, light-teal rings — iOS dark appearance),
 * 'tinted' (no tile, greyscale rings — iOS tinted appearance),
 * 'mark' (rings only in teal, for paper backgrounds).
 */
export function mark({ size = 1024, variant = "light", scale = 1 } = {}) {
  const s = size / 512;
  const sw = 25 * s * scale,
    r = 75 * s * scale,
    c = size / 2,
    dx = 37.5 * s * scale;
  const ring = { light: PAPER, dark: "#8fe0d6", tinted: "#e6e6e6", mark: TEAL }[
    variant
  ];
  const tile =
    variant === "light"
      ? `<defs><radialGradient id="bg" cx="38%" cy="30%" r="85%"><stop offset="0" stop-color="#1a8a82"/><stop offset=".6" stop-color="${TEAL}"/><stop offset="1" stop-color="${TEAL_DEEP}"/></radialGradient></defs><rect width="${size}" height="${size}" fill="url(#bg)"/>`
      : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${tile}<g fill="none" stroke="${ring}" stroke-width="${sw}"><circle cx="${c - dx}" cy="${c}" r="${r}"/><circle cx="${c + dx}" cy="${c}" r="${r}"/></g></svg>`;
}
