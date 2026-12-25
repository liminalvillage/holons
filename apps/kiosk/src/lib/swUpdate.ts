// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Self-updating for unattended screens.
//
// The service worker installs new builds eagerly (skipWaiting + claim), but
// the already-running page keeps executing its old JavaScript until a reload —
// and a wall kiosk is never reloaded by hand. Worse, browsers only check for a
// new service worker on navigation, which a kiosk also never does. Together
// that leaves deployed fixes sitting on the CDN while every screen runs
// whatever build was current when it was last power-cycled.
//
// This module closes both gaps: it polls for a new service worker on a timer
// (and whenever the screen wakes or the network comes back), and when one takes
// control it reloads the page — but only once the screen is unattended, so an update
// never yanks the board out from under someone reading, editing, or
// in the middle of a spoken request.

import { get } from "svelte/store";
import {
  rotating,
  selection,
  settingsOpen,
  userMenuOpen,
  keySheetOpen,
  completionRequest,
} from "./stores";
import { loginOpen } from "./auth";
import { status as voiceStatus, typeOpen } from "./voice/controller";
import { panelOpen } from "./voice/plan";

/**
 * How often to ask the browser to re-check the service worker script. Ten
 * minutes is cheap — a conditional request for one small script — and it bounds
 * how long a deployed fix can sit unseen on a wall screen.
 */
const UPDATE_CHECK_MS = 10 * 60 * 1000;
/** How often to re-test "is the screen unattended yet?" once an update is pending. */
const RELOAD_RETRY_MS = 30 * 1000;

/** True when nobody is using the screen and nothing user-facing is open. */
function safeToReload(): boolean {
  return (
    get(rotating) &&
    get(selection) == null &&
    get(completionRequest) == null &&
    !get(settingsOpen) &&
    !get(userMenuOpen) &&
    !get(keySheetOpen) &&
    !get(loginOpen) &&
    !get(panelOpen) &&
    !get(typeOpen) &&
    get(voiceStatus) === "idle"
  );
}

/**
 * Start the update watcher. Returns a teardown function (for symmetry with the
 * other layout-owned services; in practice the page reloads or closes).
 */
export function startSwAutoReload(): () => void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return () => {};
  }

  // Only a page that ALREADY had a controller should reload on controllerchange
  // — on the very first visit the initial worker claiming the page fires the
  // same event, and reloading there would loop a fresh install.
  const hadController = !!navigator.serviceWorker.controller;
  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  let reloading = false;

  const tryReload = () => {
    reloadTimer = null;
    if (reloading) return;
    if (safeToReload()) {
      reloading = true;
      location.reload();
    } else {
      reloadTimer = setTimeout(tryReload, RELOAD_RETRY_MS);
    }
  };

  const onControllerChange = () => {
    if (hadController && !reloadTimer && !reloading) tryReload();
  };
  navigator.serviceWorker.addEventListener(
    "controllerchange",
    onControllerChange,
  );

  // A never-navigating page must poll, or the browser never fetches the new
  // service worker script and controllerchange never fires.
  const checkNow = () => {
    navigator.serviceWorker
      .getRegistration()
      .then((reg) => reg?.update())
      .catch(() => {
        /* offline or no registration — the next check tries again */
      });
  };

  const checkTimer = setInterval(checkNow, UPDATE_CHECK_MS);

  // The timer alone leaves a screen on yesterday's build for up to a full
  // interval after it was asleep, backgrounded, or off the network — the states
  // a kiosk spends its nights in — and the moment someone walks up is the
  // moment the build should be current. So check on the way back from each.
  // The reload itself still waits for `safeToReload()`, so a screen that woke
  // because someone touched it doesn't reload under their hands.
  const onVisible = () => {
    if (document.visibilityState === "visible") checkNow();
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", checkNow);

  return () => {
    navigator.serviceWorker.removeEventListener(
      "controllerchange",
      onControllerChange,
    );
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", checkNow);
    clearInterval(checkTimer);
    if (reloadTimer) clearTimeout(reloadTimer);
  };
}
