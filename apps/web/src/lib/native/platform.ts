// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The native shell around the dashboard (iOS/Android, Capacitor). Nothing
// here runs on the web.
//
//  - Status bar: drawn over the page (capacitor.config.ts) in light text on
//    the dashboard's dark chrome; the page is padded clear of the notch and
//    the home indicator with env(safe-area-inset-*) (`html.native`).
//  - Deep links: `it.rigenerativa.holons://auth/callback` finishes a login
//    (login.ts); any other `…://<path>` opens that page. Universal / App
//    Links on the deploy (https://dashboard.holons.io/…, see
//    routes/.well-known): `/auth/app#magic=…` is an emailed sign-in link,
//    handed to Splash through the fragment; any other path opens that page.
//  - Android Back: back through the history, else put the app aside.
//  - Keyboard: the webview resizes natively; `html.keyboard-open` while typing.

import { goto } from "$app/navigation";
import { NATIVE_MAGIC_PATH } from "@holons/core/auth";
import { API_BASE, isNative } from "./api";
import { APP_SCHEME, completeLogin, isLoginCallback } from "./login";

const SAFE_AREA_CSS = `
html.native body {
  box-sizing: border-box;
  padding: env(safe-area-inset-top) env(safe-area-inset-right)
    env(safe-area-inset-bottom) env(safe-area-inset-left);
  background: #1f2937;
}
html.native.keyboard-open body { padding-bottom: 0; }
`;

/** Start the native integrations; returns the teardown. */
export async function startNative(): Promise<() => void> {
  if (!isNative) return () => {};
  const { Capacitor } = await import("@capacitor/core");
  const { App } = await import("@capacitor/app");
  const { StatusBar, Style } = await import("@capacitor/status-bar");
  const { Keyboard } = await import("@capacitor/keyboard");
  const { SplashScreen } = await import("@capacitor/splash-screen");
  const offs: Array<() => void> = [];
  const html = document.documentElement;
  html.classList.add("native", `native-${Capacitor.getPlatform()}`);
  const style = document.createElement("style");
  style.textContent = SAFE_AREA_CSS;
  document.head.appendChild(style);
  offs.push(() => style.remove());

  // Style.Dark = light text, for the dark chrome.
  void StatusBar.setStyle({ style: Style.Dark }).catch(() => {});

  const onUrl = (url: string) => {
    if (isLoginCallback(url)) return void completeLogin(url);
    if (API_BASE && url.startsWith(`${API_BASE}/`)) {
      const u = new URL(url);
      if (u.pathname.startsWith(NATIVE_MAGIC_PATH)) {
        // Splash shows "Finish signing in" for it (it listens for the hash).
        if (/^#magic=[\w.-]+$/.test(u.hash)) location.hash = u.hash;
        return;
      }
      void goto(u.pathname + u.search + u.hash);
      return;
    }
    if (url.startsWith(`${APP_SCHEME}://`)) {
      const path =
        "/" + url.slice(`${APP_SCHEME}://`.length).replace(/^\/+/, "");
      void goto(path);
    }
  };
  const urlHandle = App.addListener("appUrlOpen", (e) => onUrl(e.url));
  offs.push(() => void urlHandle.then((h) => h.remove()));
  // Opened cold by a link.
  void App.getLaunchUrl().then((l) => l?.url && onUrl(l.url));

  if (Capacitor.getPlatform() === "android") {
    const back = App.addListener("backButton", ({ canGoBack }) => {
      if (canGoBack) history.back();
      else void App.minimizeApp();
    });
    offs.push(() => void back.then((h) => h.remove()));
  }

  if (Capacitor.isPluginAvailable("Keyboard")) {
    const show = Keyboard.addListener("keyboardWillShow", () =>
      html.classList.add("keyboard-open"),
    );
    const hide = Keyboard.addListener("keyboardWillHide", () =>
      html.classList.remove("keyboard-open"),
    );
    offs.push(() => void show.then((h) => h.remove()));
    offs.push(() => void hide.then((h) => h.remove()));
  }

  void SplashScreen.hide().catch(() => {});
  return () => offs.forEach((off) => off());
}
