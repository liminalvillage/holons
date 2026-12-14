// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Kiosk configuration. The kiosk shows a single hub holon (read-only until a
// Telegram login). Which holon and which Holosphere app namespace are resolved
// here, in priority order so a caretaker can re-point the screen without a
// rebuild — or from the in-app Settings panel, which writes the same keys:
//
//   holon : ?holon=<id>  →  URL path /<id|label>  →  subdomain map (holons.ts)  →  the starred holon (localStorage)  →  VITE_KIOSK_HOLON  →  (unset → setup)
//   app   : ?app=<name>  →  Settings / localStorage  →  VITE_KIOSK_APP    →  "Holons"
//
// The kiosk reads PRODUCTION by default: the app namespace falls back to
// "Holons" (not the shared dev `HOLONS_APP`, which the web/bot point at
// HolonsDebug), and the relays fall back to the production relay set. Override
// only via the kiosk-specific `VITE_KIOSK_APP` / `VITE_KIOSK_RELAYS`.
//
// The query-param overrides are persisted to localStorage so a one-time setup
// URL survives reloads and power-cycles of the entrance display.

import { holonForHost, holonForPath } from "./holons";
import { withEdition } from "./editionEnv";
import { holonForLaunch, miniAppLaunch } from "./miniapp";
import {
  DEFAULT_WINDOW_PRESET,
  isWindowPreset,
  type FlowsWindowChoice,
} from "@holons/core/flows";
import { resolveEnforce } from "@holons/core/holosphere";
import {
  tenantFactoryOptions,
  type TenantFactoryOptions,
} from "@holons/core/tenant";
import type { TaskSort } from "./data";

const HOLON_KEY = "kiosk_holon";
const APP_KEY = "kiosk_app";
const FEDERATED_KEY = "kiosk_federated";
const LIBRARY_KEY = "kiosk_library";
const ROLES_KEY = "kiosk_roles";
const CHECKLISTS_KEY = "kiosk_checklists";
const SHIFTS_KEY = "kiosk_shifts";
const STOCK_KEY = "kiosk_stock";
const OFFERS_KEY = "kiosk_offers";
const STATUS_KEY = "kiosk_status";
const FLOWS_KEY = "kiosk_flows";
const TASKS_KEY = "kiosk_tasks";
const CALENDAR_KEY = "kiosk_calendar";
const PINNED_KEY = "kiosk_pinned";
const TAB_ORDER_KEY = "kiosk_tab_order";
const BRAND_LOGO_KEY = "kiosk_brand_logo";
const ACCENT_KEY = "kiosk_accent";
const THEME_KEY = "kiosk_theme";
const THEME_RESOLVED_KEY = "kiosk_theme_resolved";
const GEO_KEY = "kiosk_geo";
const TASK_VIEW_KEY = "kiosk_task_view";
const TASK_SORT_KEY = "kiosk_task_sort";
const TASK_DONE_KEY = "kiosk_task_show_completed";
const LIBRARY_VIEW_KEY = "kiosk_library_view";
const ROLES_VIEW_KEY = "kiosk_roles_view";
const FLOWS_VIEW_KEY = "kiosk_flows_view";
const FLOWS_UNIT_KEY = "kiosk_flows_unit";
const FLOWS_WINDOW_KEY = "kiosk_flows_window";
const STOCK_VIEW_KEY = "kiosk_stock_view";
const OFFERS_VIEW_KEY = "kiosk_offers_view";
const OFFERS_SCALE_KEY = "kiosk_offers_scale";
const CAL_VIEW_KEY = "kiosk_cal_view";
const LIBRARY_CAL_VIEW_KEY = "kiosk_library_cal_view";
const YEAR_SHAPE_KEY = "kiosk_year_shape";
const VOICE_KEY_KEY = "kiosk_voice_key";
const LANG_KEY = "kiosk_lang";
const LANG_RESOLVED_KEY = "kiosk_lang_resolved";

/** The kiosk's default accent (teal). */
export const DEFAULT_ACCENT = "#0e6b66";

/** How the day/night palette is chosen. `auto` follows local sunrise/sunset. */
export type ThemeMode = "auto" | "light" | "dark";

/**
 * Hours (device-local) the fixed-schedule fallback treats as night, used only
 * when geolocation is unavailable: dark from 19:00 until 07:00.
 */
export const DARK_FALLBACK_START_HOUR = 19;
export const DARK_FALLBACK_END_HOUR = 7;

/** Base URL of the full web dashboard the "holon" header button opens. */
export const DASHBOARD_BASE = "https://dashboard.holons.io";

/** Link to a holon's full dashboard, e.g. https://dashboard.holons.io/<id>. */
export function dashboardUrl(holonId: string): string {
  return `${DASHBOARD_BASE}/${encodeURIComponent(holonId)}`;
}

/** Where the landing page sends people who want to read the protocol. */
export const DOCS_URL = "https://docs.holons.io";
/** The open community chat (feedback, questions, what others are building). */
export const COMMUNITY_URL = "https://t.me/HolonicDAO";
/** The source. Holons is AGPL-3.0-or-later; the landing page says so. */
export const SOURCE_URL = "https://github.com/HolonicLabs/holons";

/**
 * The Telegram bot a hub is started with — @HubsNetwork_bot, the hubs
 * network's own. Public by design (it ends up in every deep link on the
 * about page); override per-deploy with `VITE_TELEGRAM_BOT_USERNAME` when a
 * fork runs its own bot.
 */
export const DEFAULT_BOT_USERNAME = "HubsNetwork_bot";

export function resolveBotUsername(): string {
  const env = import.meta.env.VITE_TELEGRAM_BOT_USERNAME as string | undefined;
  const v = (env && String(env).trim().replace(/^@/, "")) || "";
  return /^[A-Za-z0-9_]{3,}$/.test(v) ? v : DEFAULT_BOT_USERNAME;
}

/**
 * "Start a holon": Telegram's own add-to-group chooser. `?startgroup=<payload>`
 * opens the group picker (with "create a new group" right there), adds the bot
 * to the chosen chat, and delivers the payload as the group's first `/start` —
 * which is where the bot posts the link back to this screen. That round trip
 * IS the onboarding: the group is the holon, so there is nothing to sign up for.
 */
export function addToGroupUrl(payload = "hub"): string {
  return `https://t.me/${resolveBotUsername()}?startgroup=${encodeURIComponent(payload)}`;
}

/** "Talk to the bot first": a private chat, i.e. the visitor's personal holon. */
export function botChatUrl(payload = "hub"): string {
  return `https://t.me/${resolveBotUsername()}?start=${encodeURIComponent(payload)}`;
}

function readParam(name: string): string | null {
  if (typeof window === "undefined") return null;
  const v = new URLSearchParams(window.location.search).get(name);
  return v && v.trim() ? v.trim() : null;
}

function persisted(key: string): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function persist(key: string, value: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode / quota — ignore, fall back to env each load */
  }
}

function forget(key: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

// ── The bot round trip ──────────────────────────────────────────────────────
//
// Starting a holon leaves this site for Telegram, and Telegram has no way to
// hand anything back. So we leave ourselves a note: when the visitor returns to
// this tab, the landing page opens the "your holon is ready" step instead of
// making them find it again. The note expires so a screen someone poked at
// last month doesn't greet the next visitor with it.

// ── First-visit hint for the strip's "+" ──────────────────────────────────
// The "+" at the end of the tab strip is where a hub adds its community
// tools, and nothing else on the board says so. The first time a device shows
// a board, a small callout points at it; one tap anywhere and it never comes
// back on that device.

const ADD_TIP_KEY = "kiosk_add_tip";

/** Has this device already been shown the "+" callout? */
export function resolveAddTipSeen(): boolean {
  return persisted(ADD_TIP_KEY) === "1";
}

/** Record that the "+" callout has been shown and dismissed here. */
export function markAddTipSeen(): void {
  persist(ADD_TIP_KEY, "1");
}

const BOT_HANDOFF_KEY = "kiosk_bot_handoff_at";
const BOT_HANDOFF_TTL_MS = 6 * 60 * 60 * 1000;

/** Note that this device just left for Telegram to start (or open) a holon. */
export function markBotHandoff(): void {
  persist(BOT_HANDOFF_KEY, String(Date.now()));
}

/** Did this device leave for the bot recently enough to still be mid-flow? */
export function returningFromBot(now = Date.now()): boolean {
  const at = Number(persisted(BOT_HANDOFF_KEY) ?? "");
  if (!Number.isFinite(at) || at <= 0) return false;
  if (now - at > BOT_HANDOFF_TTL_MS) {
    forget(BOT_HANDOFF_KEY);
    return false;
  }
  return true;
}

/** The round trip is over — the visitor landed on a holon. */
export function clearBotHandoff(): void {
  forget(BOT_HANDOFF_KEY);
}

/** Resolve the Holosphere app namespace this kiosk connects to. */
export function resolveAppName(): string {
  const fromParam = readParam("app");
  if (fromParam) persist(APP_KEY, fromParam);
  const env = import.meta.env.VITE_KIOSK_APP as string | undefined;
  return fromParam || persisted(APP_KEY) || (env && String(env)) || "Holons";
}

/**
 * Relay URL(s) the kiosk syncs over — the wire. Kiosk-scoped
 * `VITE_KIOSK_RELAYS` wins so a single screen can be flipped without moving
 * the whole monorepo; `VITE_HOLOSPHERE_RELAYS` (the name the web app reads)
 * is honoured as the shared fallback; unset → the production relay set.
 */
/** Authorized reads: on unless VITE_HOLOSPHERE_ENFORCE says `off`. */
export function resolveEnforceReads(): boolean {
  return resolveEnforce(
    import.meta.env.VITE_HOLOSPHERE_ENFORCE as string | undefined,
  );
}

export function resolveTenantOptions(): TenantFactoryOptions {
  // The kiosk is the community edition: no tenant profile, just the relays.
  return tenantFactoryOptions({
    prefix: "VITE_",
    env: withEdition(import.meta.env),
    relays: (import.meta.env.VITE_KIOSK_RELAYS as string | undefined) || null,
  });
}

/** Resolve the holon id this kiosk displays, or null if not configured. */
export function resolveHolonId(): string | null {
  const fromParam = readParam("holon");
  // Opened as a Telegram Mini App: the holon its button named (`startapp`),
  // else the launching person's own. Never persisted, like the path.
  const fromLaunch = holonForLaunch(miniAppLaunch());
  // The URL path (`site.com/<id>` or a registered label) and a registered
  // subdomain (liminal.hubs.network → liminal) are authoritative for that URL —
  // one deploy serves every holon. No link is ever remembered: visiting a
  // holon must not re-point this device — only its star does (below), and
  // the starred holon is what a bare visit opens. `?holon=` still overrides.
  const fromPath =
    typeof window !== "undefined"
      ? holonForPath(window.location.pathname)
      : null;
  const fromSubdomain =
    typeof window !== "undefined"
      ? holonForHost(window.location.hostname)
      : null;
  const env = import.meta.env.VITE_KIOSK_HOLON as string | undefined;
  return (
    fromParam ||
    fromLaunch ||
    fromPath ||
    fromSubdomain ||
    persisted(HOLON_KEY) ||
    (env ? String(env) : null)
  );
}

/**
 * The starred holon: the one this device opens when no link names another.
 * One star per device (`lib/star.ts` is the store the UI reads).
 */
export function resolveStarredHolon(): string | null {
  return persisted(HOLON_KEY) || null;
}

/** Star a holon: a bare visit opens it from now on. */
export function starHolon(id: string): void {
  persist(HOLON_KEY, id.trim());
}

/** Take the star off: a bare visit shows the map again. */
export function unstarHolon(): void {
  forget(HOLON_KEY);
}

/**
 * What every content view shows — the "Show federated" switch: `all` (this
 * holon's own items) or `networked` (this holon plus its federation
 * partners). One device-wide choice shared by every view.
 */
export type Scope = "all" | "networked";

const SCOPE_KEY = "kiosk_scope";

/**
 * Derive the scope from what's on disk, honouring pre-switch devices.
 * Priority: an explicit `kiosk_scope` wins — the retired `personal` value
 * (the old Show pill's me-filter) reads as `all`, the holon's own items being
 * the nearest thing; else the legacy federated toggle; else `all`. Pure so
 * the matrix is testable.
 */
export function scopeFromLegacy(v: {
  scope: string | null;
  federated: string | null;
}): Scope {
  if (v.scope === "all" || v.scope === "networked") return v.scope;
  if (v.scope === "personal") return "all";
  if (v.federated === "1") return "networked";
  return "all";
}

/** Resolve the persisted scope (re-mapping legacy keys on every load). */
export function resolveScope(): Scope {
  return scopeFromLegacy({
    scope: persisted(SCOPE_KEY),
    federated: persisted(FEDERATED_KEY),
  });
}

/** Persist the scope chosen from the Show federated switch. */
export function setScope(scope: Scope): void {
  persist(SCOPE_KEY, scope);
}

/**
 * A caretaker's preference for an optional content tab (Library / Roles):
 * explicitly shown, explicitly hidden, or — the default — `auto`, where the
 * tab appears exactly when its lens has content. Auto is stored as *absence*
 * of the key, so a device the caretaker never configured follows the content.
 */
export type TabPref = "on" | "off" | "auto";

function resolveTabPref(key: string): TabPref {
  const v = persisted(key);
  return v === "1" ? "on" : v === "0" ? "off" : "auto";
}

function setTabPref(key: string, pref: TabPref): void {
  if (pref === "auto") forget(key);
  else persist(key, pref === "on" ? "1" : "0");
}

/** A tab a view extension adds: `auto` (shown where the holon has it) unless the caretaker chose. */
export function resolveExtensionPref(id: string): TabPref {
  return resolveTabPref(`kiosk_ext_${id}`);
}

/** Persist the caretaker's choice for an extension's tab. */
export function setExtensionPref(id: string, pref: TabPref): void {
  setTabPref(`kiosk_ext_${id}`, pref);
}

/** The Library tab preference; `auto` (content-driven) unless the caretaker chose. */
export function resolveLibraryPref(): TabPref {
  return resolveTabPref(LIBRARY_KEY);
}

/** Persist the Library-tab preference (`auto` clears the stored choice). */
export function setLibraryPref(pref: TabPref): void {
  setTabPref(LIBRARY_KEY, pref);
}

/** The Roles tab preference; `auto` (content-driven) unless the caretaker chose. */
export function resolveRolesPref(): TabPref {
  return resolveTabPref(ROLES_KEY);
}

/** Persist the Roles-tab preference (`auto` clears the stored choice). */
export function setRolesPref(pref: TabPref): void {
  setTabPref(ROLES_KEY, pref);
}

/** The Lists (checklists) tab preference — same tri-state as Library/Roles. */
export function resolveChecklistsPref(): TabPref {
  return resolveTabPref(CHECKLISTS_KEY);
}

/** Persist the Lists-tab preference (`auto` clears the stored choice). */
export function setChecklistsPref(pref: TabPref): void {
  setTabPref(CHECKLISTS_KEY, pref);
}

/** The Shifts tab preference — same tri-state as Library/Roles/Lists. */
export function resolveShiftsPref(): TabPref {
  return resolveTabPref(SHIFTS_KEY);
}

/** Persist the Shifts-tab preference (`auto` clears the stored choice). */
export function setShiftsPref(pref: TabPref): void {
  setTabPref(SHIFTS_KEY, pref);
}

/** The Stock tab preference — same tri-state as Library/Roles/Lists. */
export function resolveStockPref(): TabPref {
  return resolveTabPref(STOCK_KEY);
}

/** Persist the Stock-tab preference (`auto` clears the stored choice). */
export function setStockPref(pref: TabPref): void {
  setTabPref(STOCK_KEY, pref);
}

/** The Offers tab preference — same tri-state; `auto` shows it once the holon has an offer or a need. */
export function resolveOffersPref(): TabPref {
  return resolveTabPref(OFFERS_KEY);
}

/** Persist the Offers-tab preference (`auto` clears the stored choice). */
export function setOffersPref(pref: TabPref): void {
  setTabPref(OFFERS_KEY, pref);
}

/**
 * Relay(s) the Shifts board reads Elinor-format occurrences from
 * (docs/shifts-elinor.md). Kiosk-scoped `VITE_KIOSK_SHIFT_RELAYS` wins;
 * the default is the Commons Hub relay Elinor itself publishes to — the
 * schedule only shows for holons that actually have shifts there, so a
 * kiosk with no shifts costs one empty query per refresh.
 */
export function resolveShiftRelays(): string[] {
  const env =
    (import.meta.env.VITE_KIOSK_SHIFT_RELAYS as string | undefined) ||
    "wss://relay.commonshub.dev";
  return String(env)
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean);
}

/**
 * Coordinator pubkey (hex) whose kind-31923 occurrences are trusted. Unset →
 * any author's occurrences are shown (fine for development; set it on a
 * production deploy so a stranger can't inject shifts onto the screen).
 */
export function resolveShiftCoordinator(): string | null {
  const env = import.meta.env.VITE_KIOSK_SHIFT_COORDINATOR as
    | string
    | undefined;
  const v = (env && String(env).trim().toLowerCase()) || "";
  return /^[0-9a-f]{64}$/.test(v) ? v : null;
}

/**
 * Whether the optional Status tab (a ranked contribution leaderboard) is shown.
 * Off by default — a caretaker opts in from Settings, since not every hub wants
 * to surface member rankings on the screen.
 */
export function resolveStatusEnabled(): boolean {
  return persisted(STATUS_KEY) === "1";
}

/** Persist the Status-tab toggle. */
export function setStatusEnabled(on: boolean): void {
  persist(STATUS_KEY, on ? "1" : "0");
}

/**
 * Whether the Flows board is shown. Like Status, a pure caretaker opt-in
 * rather than content-driven: a hub with expenses still may not want its
 * finances on a screen by the door.
 */
export function resolveFlowsEnabled(): boolean {
  return persisted(FLOWS_KEY) === "1";
}

/** Persist the Flows-tab toggle. */
export function setFlowsEnabled(on: boolean): void {
  persist(FLOWS_KEY, on ? "1" : "0");
}

/**
 * Whether the Tasks board is shown. On by default — it is the kiosk's home
 * view — but a hub that runs on the calendar or the library alone can take
 * the task list off the screen from Settings.
 */
export function resolveTasksEnabled(): boolean {
  return persisted(TASKS_KEY) !== "0";
}

/** Persist the Tasks-tab toggle. */
export function setTasksEnabled(on: boolean): void {
  persist(TASKS_KEY, on ? "1" : "0");
}

/** Whether the Calendar is shown — on by default, a caretaker opt-out. */
export function resolveCalendarEnabled(): boolean {
  return persisted(CALENDAR_KEY) !== "0";
}

/** Persist the Calendar-tab toggle. */
export function setCalendarEnabled(on: boolean): void {
  persist(CALENDAR_KEY, on ? "1" : "0");
}

/**
 * The order the tabs sit in on the strip (a caretaker drags them), as a list
 * of tab ids — empty when never rearranged, so the default order applies.
 * Ids that no longer exist are tolerated by the reader (`$lib/taborder`).
 */
export function resolveTabOrder(): string[] {
  const v = persisted(TAB_ORDER_KEY);
  return v
    ? v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
}

/** Persist the tab order (an empty list clears it, back to the default). */
export function setTabOrder(ids: readonly string[]): void {
  if (ids.length) persist(TAB_ORDER_KEY, ids.join(","));
  else forget(TAB_ORDER_KEY);
}

/**
 * The tab the kiosk is pinned to, or null to auto-rotate. Pinning lets a
 * caretaker park the screen on one view (e.g. always the Calendar). Persisted so
 * it survives a power-cycle. The id is validated against live tabs by the caller.
 */
export function resolvePinnedTab(): string | null {
  return persisted(PINNED_KEY);
}

/** Persist (or clear, when null) the pinned tab. */
export function setPinnedTab(id: string | null): void {
  if (id) persist(PINNED_KEY, id);
  else forget(PINNED_KEY);
}

/**
 * A custom logo for the header, stored as a data URL (uploaded image) or any
 * image URL. null means "use the bundled kiosk logo".
 */
export function resolveBrandLogo(): string | null {
  return persisted(BRAND_LOGO_KEY);
}

/** Persist (or clear, when null/blank) the custom header logo. */
export function setBrandLogo(value: string | null): void {
  if (value && value.trim()) persist(BRAND_LOGO_KEY, value);
  else forget(BRAND_LOGO_KEY);
}

/**
 * OpenAI API key for the serverless "direct" voice mode. Settings no longer
 * offers a field for it — a deploy holds its key server-side (/api/ai/voice)
 * instead — but a key an earlier build stored on THIS device is still
 * honoured, so a kiosk already set up that way keeps speaking. There is no
 * build-time key: anything baked into the bundle is readable by whoever can
 * load the site.
 */
export function resolveVoiceKey(): string | null {
  return deviceVoiceKey();
}

/**
 * Just the key stored on THIS device (no env fallback). Its presence is an
 * explicit "speak via the API" choice a caretaker made in an earlier build, so
 * the voice mode resolution lets it outrank a VITE_VOICE_WS_URL baked into the
 * build — a dev machine's localhost WS URL means nothing on a kiosk device.
 * Nothing writes this key any more; clearing one means clearing the device's
 * site data.
 */
export function deviceVoiceKey(): string | null {
  const stored = persisted(VOICE_KEY_KEY);
  return stored && stored.trim() ? stored.trim() : null;
}

/** The accent colour (hex), used for the teal-derived UI. Defaults to teal. */
export function resolveAccent(): string {
  return persisted(ACCENT_KEY) || DEFAULT_ACCENT;
}

/** Persist (or reset to default, when blank) the accent colour. */
export function setAccent(value: string | null): void {
  if (value && value.trim() && value.trim() !== DEFAULT_ACCENT) {
    persist(ACCENT_KEY, value.trim());
  } else {
    forget(ACCENT_KEY);
  }
}

/** Resolve the caretaker's theme preference; `auto` (sunset-driven) by default. */
export function resolveThemeMode(): ThemeMode {
  const v = persisted(THEME_KEY);
  return v === "light" || v === "dark" ? v : "auto";
}

/** Persist (or reset to `auto`, when auto) the theme preference. */
export function setThemeMode(mode: ThemeMode): void {
  if (mode === "auto") forget(THEME_KEY);
  else persist(THEME_KEY, mode);
}

/**
 * How the UI language is chosen. `auto` (the default, stored as absence of
 * the key) follows the holon's `settings.language`, then the device locale.
 */
export type LangMode = "auto" | "en" | "it" | "es";

/** Resolve the caretaker's language preference; `auto` by default. */
export function resolveLangMode(): LangMode {
  const v = persisted(LANG_KEY);
  return v === "en" || v === "it" || v === "es" ? v : "auto";
}

/** Persist (or reset to `auto`, when auto) the language preference. */
export function setLangMode(mode: LangMode): void {
  if (mode === "auto") forget(LANG_KEY);
  else persist(LANG_KEY, mode);
}

/**
 * Mirror of the last *resolved* language, read by the pre-hydration script in
 * app.html so a reload paints the right `<html lang>` even in `auto` mode.
 */
export function setResolvedLang(l: "en" | "it" | "es"): void {
  persist(LANG_RESOLVED_KEY, l);
}

/**
 * How the Tasks view lays out the backlog: the post-it wall, a compact list,
 * or the auto-arranged dependency graph. Anyone can switch it from the view's
 * Layout pill; the choice sticks per device. Whose tasks appear is the
 * orthogonal `Scope` above. The one-card-at-a-time deck is not a layout: it
 * is the full-screen "Choose" deck, opened from its button or `/choose`.
 */
export type TaskViewMode = "cards" | "list" | "graph";

/** Below this width the kiosk is a phone, not a wall display (matches TabBar). */
const MOBILE_MAX_WIDTH_PX = 560;

/**
 * True on a phone-sized display: EITHER dimension under the mobile breakpoint,
 * so a rotated phone is still a phone. Tablets and wall displays (both
 * dimensions larger) are not — they keep kiosk behaviours like auto-rotation.
 */
export function isPhoneDisplay(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia(
    `(max-width: ${MOBILE_MAX_WIDTH_PX}px), (max-height: ${MOBILE_MAX_WIDTH_PX}px)`,
  ).matches;
}

/**
 * Resolve the Tasks view mode. A saved choice always wins; with none — or
 * the retired "swipe" layout, now the Choose deck — phones default to the
 * compact list and larger displays to the post-it wall.
 */
export function resolveTaskView(): TaskViewMode {
  const v = persisted(TASK_VIEW_KEY);
  if (v === "cards" || v === "list" || v === "graph") return v;
  // Legacy "personal" mode rendered the list (its me-filter is retired).
  if (v === "personal") return "list";
  const mobile =
    typeof window !== "undefined" &&
    window.matchMedia?.(`(max-width: ${MOBILE_MAX_WIDTH_PX}px)`).matches;
  return mobile ? "list" : "cards";
}

/** Persist the Tasks view mode. */
export function setTaskView(mode: TaskViewMode): void {
  persist(TASK_VIEW_KEY, mode);
}

/** The Tasks backlog ordering (the Sort pill); `loved` unless chosen. */
export function resolveTaskSort(): TaskSort {
  const v = persisted(TASK_SORT_KEY);
  return v === "new" || v === "manual" ? v : "loved";
}

/** Persist the Tasks backlog ordering. */
export function setTaskSort(sort: TaskSort): void {
  persist(TASK_SORT_KEY, sort);
}

/** Whether the Tasks views show completed tasks too (faded); off unless chosen. */
export function resolveShowCompleted(): boolean {
  return persisted(TASK_DONE_KEY) === "1";
}

/** Persist the Tasks views' Done switch. */
export function setShowCompleted(on: boolean): void {
  persist(TASK_DONE_KEY, on ? "1" : "0");
}

const HOLOGRAMS_KEY = "kiosk_holograms";

/** Whether the boards show holograms; on unless switched off. */
export function resolveShowHolograms(): boolean {
  return persisted(HOLOGRAMS_KEY) !== "0";
}

/** Persist the Filters sheet's Holograms switch. */
export function setShowHolograms(on: boolean): void {
  persist(HOLOGRAMS_KEY, on ? "1" : "0");
}

/**
 * How the Library view lays out the things: the icon card grid, a compact
 * list, or the booking calendar (when each thing is out). Same Layout pill as
 * the Tasks view; the choice sticks per device.
 */
export type LibraryViewMode = "cards" | "list" | "calendar";

/** Resolve the Library view mode; the card grid (wall) is the default. */
export function resolveLibraryView(): LibraryViewMode {
  const v = persisted(LIBRARY_VIEW_KEY);
  if (v === "cards" || v === "list" || v === "calendar") return v;
  // Legacy "personal" mode rendered the compact rows — closest is the list.
  if (v === "personal") return "list";
  return "cards";
}

/** Persist the Library view mode. */
export function setLibraryView(mode: LibraryViewMode): void {
  persist(LIBRARY_VIEW_KEY, mode);
}

/**
 * How the Roles board lays out the roles: compact rows, today-holder cards
 * (wall) or the Mon→Sun week grid. Same Layout pill as the other views; the
 * choice sticks per device.
 */
export type RolesViewMode = "cards" | "list" | "week";

/** Resolve the Roles view mode; the cards are the default. */
export function resolveRolesView(): RolesViewMode {
  const v = persisted(ROLES_VIEW_KEY);
  if (v === "cards" || v === "list" || v === "week") return v;
  // Legacy "personal" mode rendered the filtered week grid.
  if (v === "personal") return "week";
  return "cards";
}

/** Persist the Roles view mode. */
export function setRolesView(mode: RolesViewMode): void {
  persist(ROLES_VIEW_KEY, mode);
}

/**
 * How the Flows board reads the ledger: the Sankeys (movement + allocation),
 * or the balances — the mutual credit behind the shared expenses. Same
 * Layout pill as the other views; the choice sticks per device.
 */
export type FlowsViewMode = "mine" | "balances" | "graph";

/**
 * Resolve the Flows view mode: the viewer's own balance, everyone's
 * balances, or the graph. The graph is the default — it needs no login.
 */
export function resolveFlowsView(): FlowsViewMode {
  const v = persisted(FLOWS_VIEW_KEY);
  return v === "balances" || v === "mine" ? v : "graph";
}

/** Persist the Flows view mode. */
export function setFlowsView(mode: FlowsViewMode): void {
  persist(FLOWS_VIEW_KEY, mode);
}

/**
 * The unit the Flows charts are drawn in: `all` (every unit, one chart
 * each) or a track key such as `money:eur`. Picked in the Flows settings
 * drawer; sticks per device.
 */
export function resolveFlowsUnit(): string {
  return persisted(FLOWS_UNIT_KEY) || "all";
}

/** Persist the Flows unit. */
export function setFlowsUnit(id: string): void {
  persist(FLOWS_UNIT_KEY, id);
}

/**
 * The period the Flows board covers — a named preset, or custom bounds as
 * local dates. Picked in the Flows settings drawer; sticks per device.
 */
export function resolveFlowsWindow(): FlowsWindowChoice {
  const raw = persisted(FLOWS_WINDOW_KEY);
  if (raw) {
    try {
      const v = JSON.parse(raw) as Partial<FlowsWindowChoice> | null;
      if (v && isWindowPreset(v.preset))
        return {
          preset: v.preset,
          from: typeof v.from === "string" ? v.from : null,
          to: typeof v.to === "string" ? v.to : null,
        };
    } catch {
      /* a stale or hand-edited value: fall back to the default */
    }
  }
  return { preset: DEFAULT_WINDOW_PRESET };
}

/** Persist the Flows period. */
export function setFlowsWindow(choice: FlowsWindowChoice): void {
  persist(FLOWS_WINDOW_KEY, JSON.stringify(choice));
}

/**
 * How the Stock board reads the shelves: the shelf itself (what is on hand,
 * item by item), the reorder (what to buy to reach the targets), or the
 * moves (what the federation could shift from surplus to shortage). Same
 * Layout pill as the other views; the choice sticks per device.
 */
export type StockViewMode = "shelf" | "reorder" | "moves";

/** Resolve the Stock view mode; the shelf is the default. */
export function resolveStockView(): StockViewMode {
  const v = persisted(STOCK_VIEW_KEY);
  return v === "reorder" || v === "moves" ? v : "shelf";
}

/** Persist the Stock view mode. */
export function setStockView(mode: StockViewMode): void {
  persist(STOCK_VIEW_KEY, mode);
}

/**
 * The Offers board's lanes (its Layout pill): supply (what is on the
 * table), matches (who could serve whom), demand (the needs). Sticks per
 * device like the other layouts.
 */
export type OffersViewMode = "supply" | "matches" | "demand";

export function resolveOffersView(): OffersViewMode {
  const v = persisted(OFFERS_VIEW_KEY);
  return v === "supply" || v === "matches" ? v : "demand";
}

export function setOffersView(mode: OffersViewMode): void {
  persist(OFFERS_VIEW_KEY, mode);
}

/** The Offers board's scale pill (this holon / partners / a cell level), per device. */
export function resolveOffersScale(): string {
  return persisted(OFFERS_SCALE_KEY) ?? "partners";
}

export function setOffersScale(id: string): void {
  persist(OFFERS_SCALE_KEY, id);
}

/**
 * The Calendar's time window (its Layout pill): one day, the week, the
 * month grid, the whole year as a lunar timeline, or the recurring quests
 * as orbits. Same per-device stickiness as the other views' layout choices.
 */
export type CalendarMode = "day" | "week" | "month" | "year" | "orbits";

/** Resolve the Calendar mode; the single day is the default. */
export function resolveCalendarView(): CalendarMode {
  const v = persisted(CAL_VIEW_KEY);
  return v === "week" || v === "month" || v === "year" || v === "orbits"
    ? v
    : "day";
}

/**
 * How the year window draws: two straight lines (the year, then the moon
 * we're in), or one dial — the year as the outer ring, the moon inside it.
 */
export type YearShape = "linear" | "radial";

/** Resolve the year window's shape; the straight lines are the default. */
export function resolveYearShape(): YearShape {
  return persisted(YEAR_SHAPE_KEY) === "radial" ? "radial" : "linear";
}

/** Persist the year window's shape. */
export function setYearShape(shape: YearShape): void {
  persist(YEAR_SHAPE_KEY, shape);
}

/** Persist the Calendar mode. */
export function setCalendarView(mode: CalendarMode): void {
  persist(CAL_VIEW_KEY, mode);
}

/**
 * The Library booking calendar's own window. It runs the same CalendarView,
 * but it answers a different question — "which stretches is this thing gone
 * for?" — so it keeps its own default (the month grid, where a span reads as
 * a stretch) and its own stickiness, rather than inheriting whatever the
 * Calendar tab was last left on.
 */
export function resolveLibraryCalendarView(): CalendarMode {
  const v = persisted(LIBRARY_CAL_VIEW_KEY);
  return v === "day" || v === "week" || v === "year" ? v : "month";
}

/** Persist the Library booking calendar's window. */
export function setLibraryCalendarView(mode: CalendarMode): void {
  persist(LIBRARY_CAL_VIEW_KEY, mode);
}

/**
 * Remember the palette last shown so a reload/power-cycle can restore it before
 * the controller recomputes — this is what the boot script in `app.html` reads
 * to avoid a flash of the wrong theme.
 */
export function setResolvedTheme(theme: "light" | "dark"): void {
  persist(THEME_RESOLVED_KEY, theme);
}

/** Last known device coordinates, cached so sunset tracking survives offline. */
export function resolveGeo(): { lat: number; lng: number } | null {
  const raw = persisted(GEO_KEY);
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as { lat?: unknown; lng?: unknown };
    if (typeof o.lat === "number" && typeof o.lng === "number") {
      return { lat: o.lat, lng: o.lng };
    }
  } catch {
    /* corrupt entry — ignore, fall back to fixed hours */
  }
  return null;
}

/** Cache the latest geolocation fix for offline sunrise/sunset computation. */
export function setGeo(geo: { lat: number; lng: number }): void {
  persist(GEO_KEY, JSON.stringify(geo));
}

/** Seconds each view is shown before the kiosk auto-advances to the next. */
export const FLIP_INTERVAL_MS = 16_000;

/**
 * Stillness required before any autoplay (tab rotation, auto-scroll glide)
 * kicks in: minutes with no interaction while the page is actually visible.
 * Time spent on another browser tab never counts — the countdown restarts
 * from zero when the page becomes visible again.
 */
export const RESUME_AFTER_IDLE_MS = 300_000;
