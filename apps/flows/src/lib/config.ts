// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// Flows configuration — which Pot, which Holosphere namespace, which relays,
// and the device's own preferences. Resolution order (mirrors wequest):
//
//   home pot  : localStorage  →  VITE_FLOWS_POT  →  "" (nothing to show)
//   shown pot : ?pot=<holon>  →  this tab's sessionStorage  →  the home Pot
//   app       : ?app=<name>   →  localStorage  →  VITE_FLOWS_APP  →
//               "HolonsDebug" in dev / "Holons" in production builds
//
// The HOME Pot is the one this device opens on. A link's `?pot=` is a way to
// look at another Pot, not a change of home: it lasts for this tab (through
// reloads, in sessionStorage) and a fresh open is home again. Only a device
// with no home Pot yet takes the one a link names as its home. `?app=`
// persists to localStorage so a one-time setup URL survives reloads.

import {
  resolveEnforce,
  resolveRelays as coreResolveRelays,
} from "@holons/core/holosphere";

const POT_KEY = "flows_pot";
/** sessionStorage: the Pot this tab is looking at, while it is not home. */
const SHOWN_POT_KEY = "flows_pot_shown";
const APP_KEY = "flows_app";
const THEME_KEY = "flows_theme";
const LANG_KEY = "flows_lang";
const LANG_RESOLVED_KEY = "flows_lang_resolved";

function persisted(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function persist(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode — the choice lasts this visit */
  }
}

function forget(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* private mode */
  }
}

function fromQueryOrStorage(param: string, storageKey: string): string {
  if (typeof window === "undefined") return "";
  try {
    const q = new URLSearchParams(window.location.search).get(param);
    if (q && q.trim()) {
      persist(storageKey, q.trim());
      return q.trim();
    }
  } catch {
    /* no URL to read */
  }
  return persisted(storageKey);
}

export function resolveAppName(): string {
  return (
    fromQueryOrStorage("app", APP_KEY) ||
    import.meta.env.VITE_FLOWS_APP ||
    // An unconfigured DEV run must not write to the production graph.
    (import.meta.env.DEV ? "HolonsDebug" : "Holons")
  );
}

/** The home Pot: the one this device opens on, else the deployment's. */
export function resolveHomePot(): string {
  return persisted(POT_KEY) || import.meta.env.VITE_FLOWS_POT || "";
}

function shownInTab(): string {
  try {
    return sessionStorage.getItem(SHOWN_POT_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}

/**
 * Note the Pot this tab is looking at while it is not the home Pot, so a
 * reload stays on it; '' when the tab is (back) home.
 */
export function rememberShownPot(holon: string): void {
  const id = String(holon ?? "").trim();
  try {
    if (id) sessionStorage.setItem(SHOWN_POT_KEY, id);
    else sessionStorage.removeItem(SHOWN_POT_KEY);
  } catch {
    /* private mode — the visit lasts until the reload */
  }
}

/**
 * The Pot to show: the one the address names (`?pot=`), else the one this
 * tab was looking at, else home. A device with no home Pot takes the one the
 * address names as its home; any other keeps its home and only looks.
 */
export function resolvePot(): string {
  const home = resolveHomePot();
  if (typeof window === "undefined") return home;
  let asked = "";
  try {
    asked =
      new URLSearchParams(window.location.search).get("pot")?.trim() ?? "";
  } catch {
    /* no URL to read */
  }
  if (asked) {
    if (!home) rememberPot(asked);
    rememberShownPot(home && asked !== home ? asked : "");
    return asked;
  }
  return shownInTab() || home;
}

/** Make `holon` the home Pot: the one this device opens on. */
export function rememberPot(holon: string): void {
  const id = String(holon ?? "").trim();
  if (id) persist(POT_KEY, id);
  else forget(POT_KEY);
}

/** Relay URLs — the wire. `VITE_FLOWS_RELAYS`, else the shared
 *  `VITE_HOLOSPHERE_RELAYS`, else the production relay set. */
export function resolveRelays(): string[] {
  return coreResolveRelays(
    import.meta.env.VITE_FLOWS_RELAYS ||
      import.meta.env.VITE_HOLOSPHERE_RELAYS ||
      "",
  );
}

/** Authorized reads: on unless VITE_HOLOSPHERE_ENFORCE says `off`. */
export function resolveEnforceReads(): boolean {
  return resolveEnforce(
    import.meta.env.VITE_HOLOSPHERE_ENFORCE as string | undefined,
  );
}

/**
 * Dev only: a flow graph to draw instead of the published snapshot. The dev
 * server always draws the fixture in `dev/graph.json` (the Artizen
 * funds and projects with made-up people under them), so no relay and no
 * publish is needed to work on the app. `?graph=/some.json` draws another
 * file (a `FlowGraph`, as `--out` of the publish script saves it) and
 * `?graph=live` — or `VITE_FLOWS_GRAPH=live`, for a whole dev run against
 * a local relay — reads the relays as production does. Never read in a
 * production build.
 */
export const DEV_GRAPH_URL = "/__dev-graph.json";

export function resolveDevGraphUrl(): string {
  if (!import.meta.env.DEV || typeof window === "undefined") return "";
  if (import.meta.env.VITE_FLOWS_GRAPH === "live") return "";
  try {
    const asked = new URLSearchParams(window.location.search).get("graph");
    if (asked === "live") return "";
    return asked || DEV_GRAPH_URL;
  } catch {
    return DEV_GRAPH_URL;
  }
}

/**
 * The Artizen map, for a look at the whole network beside one's own pot:
 * in dev the bundled fixture (it is the Artizen Pot), in a build — or a dev
 * run reading the relays — the Pot `VITE_FLOWS_ARTIZEN_POT` names — read in the namespace this app runs in.
 * Null when there is none to show.
 */
export type ArtizenView =
  | { kind: "fixture"; url: string }
  | { kind: "pot"; id: string };

export function resolveArtizenView(): ArtizenView | null {
  // A dev run reading the relays (`VITE_FLOWS_GRAPH=live`) is a build in
  // all but name: the fixture is not its network.
  if (import.meta.env.DEV && import.meta.env.VITE_FLOWS_GRAPH !== "live")
    return { kind: "fixture", url: DEV_GRAPH_URL };
  const id = String(import.meta.env.VITE_FLOWS_ARTIZEN_POT ?? "").trim();
  return id ? { kind: "pot", id } : null;
}

/** How the day/night palette is chosen. `auto` follows the device. */
export type ThemeMode = "auto" | "light" | "dark";

export function resolveThemeMode(): ThemeMode {
  const v = persisted(THEME_KEY);
  return v === "light" || v === "dark" ? v : "auto";
}

export function setThemeMode(mode: ThemeMode): void {
  if (mode === "auto") forget(THEME_KEY);
  else persist(THEME_KEY, mode);
}

export type LangMode = "auto" | "en" | "it" | "es";

export function resolveLangMode(): LangMode {
  const v = persisted(LANG_KEY);
  return v === "en" || v === "it" || v === "es" ? v : "auto";
}

export function setLangMode(mode: LangMode): void {
  if (mode === "auto") forget(LANG_KEY);
  else persist(LANG_KEY, mode);
}

/** Mirror of the last resolved language, read by app.html before hydration. */
export function setResolvedLang(l: "en" | "it" | "es"): void {
  persist(LANG_RESOLVED_KEY, l);
}

/** Below this width the diagrams draw one column of provenance, not two. */
export const NARROW_PX = 480;
