// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Kiosk i18n: a tiny typed message layer over the en/it/es catalogs.
//
// The displayed language resolves as: caretaker pin (Settings) → the holon's
// own `settings.language` → the device locale → English. Components read the
// reactive translator (`{$t("key")}` in markup) so a language switch re-renders
// live; imperative .ts call sites (toasts, spoken errors) snapshot it with
// `tr()` at event time. Module-level consts must never hold a translated
// string — store `MessageKey`s and resolve where a `$t` dependency is visible
// to the compiler.
//
// NOTE: this module must not import `$lib/stores` (stores imports from here —
// a value cycle would break module init). The holon-language fallback is fed
// by `+layout.svelte`, which owns the holosphere lifecycle.

import { writable, derived, get, type Readable } from "svelte/store";
import {
  fillHolonNoun,
  holonWords,
  resolveHolonNoun,
} from "@holons/core/vocabulary";
import { setResolvedLang, type LangMode } from "../config";
import type { Msg } from "./types";
import { en, type MessageKey } from "./en";
import { it } from "./it";
import { es } from "./es";
import { businessEn, businessIt, businessEs, type Overlay } from "./business";
import { edition } from "../edition";
import type { Edition } from "@holons/core/edition";

export type Lang = "en" | "it" | "es";
export type Params = Record<string, string | number>;
export type Translator = (key: MessageKey, params?: Params) => string;
export type { MessageKey, LangMode };

export const LANGS: readonly Lang[] = ["en", "it", "es"];

const CATALOGS: Record<Lang, Record<MessageKey, Msg>> = { en, it, es };

/** Caretaker device preference; hydrated from config in `+layout.svelte`. */
export const langMode = writable<LangMode>("auto");

/** The displayed holon's `settings.language`, when loaded and supported. */
export const holonLang = writable<Lang | null>(null);

/**
 * The language when it is affirmatively known — a caretaker pin or the
 * holon's own setting — else null. Used as the Whisper transcription hint:
 * a mere device-locale fallback must NOT pin transcription, so a visitor
 * speaking another language still gets transcribed.
 */
export function affirmativeLang(
  mode: LangMode,
  holon: Lang | null,
): Lang | null {
  if (mode !== "auto") return mode;
  return holon;
}

/** Pure resolution: pin → holon setting → device locale → English. */
export function resolveLang(
  mode: LangMode,
  holon: Lang | null,
  deviceLocale: string,
): Lang {
  if (mode !== "auto") return mode;
  if (holon) return holon;
  const nav = deviceLocale.slice(0, 2).toLowerCase();
  return nav === "it" || nav === "es" ? nav : "en";
}

/** The language the kiosk displays right now. */
export const lang: Readable<Lang> = derived([langMode, holonLang], ([$m, $h]) =>
  resolveLang(
    $m,
    $h,
    typeof navigator !== "undefined" ? (navigator.language ?? "") : "",
  ),
);

/** BCP-47 tag for `Intl` / `toLocale*` call sites ("en" | "it" | "es"). */
export const locale: Readable<string> = lang;

/** Render one message: plural pick by `params.n`, then `{slot}` fill-in. */
export function formatMsg(msg: Msg, params?: Params): string {
  const raw =
    typeof msg === "string"
      ? msg
      : Number(params?.n) === 1
        ? msg.one
        : msg.other;
  return raw.replace(/\{(\w+)\}/g, (whole, k: string) =>
    params?.[k] != null ? String(params[k]) : whole,
  );
}

/**
 * What this deployment calls a holon ("hub" on hubs.network, "holon" on
 * holons.io, …): `VITE_HOLON_NOUN` in the root `.env`, else the serving host.
 * Catalog copy writes `{@holon}`, `{@a_holon}`, … and the translator fills
 * them (see @holons/core/vocabulary).
 */
export const HOLON_NOUN = resolveHolonNoun({
  setting: import.meta.env.VITE_HOLON_NOUN as string | undefined,
  host: typeof location !== "undefined" ? location.hostname : null,
});

const BUSINESS: Record<Lang, Overlay> = {
  en: businessEn,
  it: businessIt,
  es: businessEs,
};

/**
 * Pure translator factory — exported for tests. Per key: the org edition's
 * business overlay (same language) → the community catalog → English, then
 * the deployment's holon noun fills the `{@…}` tokens. The community edition
 * reads the catalogs unchanged.
 */
export function makeTranslator(
  l: Lang,
  noun: string = HOLON_NOUN,
  ed: Edition = "community",
): Translator {
  const cat = CATALOGS[l];
  const over = ed === "org" ? BUSINESS[l] : undefined;
  const words = holonWords(noun, l);
  return (key, params) =>
    fillHolonNoun(formatMsg(over?.[key] ?? cat[key] ?? en[key], params), words);
}

/** Reactive translator: `{$t("tabs.tasks")}` in markup re-renders on switch. */
export const t: Readable<Translator> = derived([lang, edition], ([$l, $e]) =>
  makeTranslator($l, HOLON_NOUN, $e),
);

/**
 * Imperative snapshot for .ts call sites (toasts, errors) — call at event
 * time, never to initialise a module or component const.
 */
export function tr(key: MessageKey, params?: Params): string {
  return get(t)(key, params);
}

/**
 * Side effects of the resolved language: keep `<html lang>` current (screen
 * readers, hyphenation) and mirror it for the pre-hydration app.html script.
 */
export function startI18n(): () => void {
  return lang.subscribe((l) => {
    if (typeof document !== "undefined") document.documentElement.lang = l;
    setResolvedLang(l);
  });
}
