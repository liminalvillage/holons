// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The native shell around the kiosk (iOS/Android, Capacitor). Nothing here
// runs on the web.
//
//  - Status bar: drawn over the page (capacitor.config.ts), which already
//    keeps clear of the notch with env(safe-area-inset-*); its text follows
//    the day/night palette.
//  - Deep links: `it.rigenerativa.hubsnetwork://auth/callback` finishes a
//    login (login.ts); any other `…://<holon>/<tab>` opens that board, and
//    so does a universal / App Link https://hubs.network/<holon>/<tab>
//    (routes/.well-known).
//  - Android Back: back through the history, else put the app aside.
//  - Keyboard: the webview resizes natively; `html.keyboard-open` lets a
//    sheet drop its bottom inset while typing.

import { goto } from "$app/navigation";
import { API_BASE, isNative } from "./api";
import { APP_SCHEME, completeLogin, isLoginCallback } from "./login";

/** Start the native integrations; returns the teardown. */
export async function startNative(palette: {
  subscribe: (fn: (v: "light" | "dark") => void) => () => void;
}): Promise<() => void> {
  if (!isNative) return () => {};
  const { Capacitor } = await import("@capacitor/core");
  const { App } = await import("@capacitor/app");
  const { StatusBar, Style } = await import("@capacitor/status-bar");
  const { Keyboard } = await import("@capacitor/keyboard");
  const { SplashScreen } = await import("@capacitor/splash-screen");
  const offs: Array<() => void> = [];
  const html = document.documentElement;
  html.classList.add("native", `native-${Capacitor.getPlatform()}`);

  offs.push(
    palette.subscribe((theme) => {
      // Style.Dark = light text, for the dark palette.
      void StatusBar.setStyle({
        style: theme === "dark" ? Style.Dark : Style.Light,
      }).catch(() => {});
    }),
  );

  const onUrl = (url: string) => {
    if (isLoginCallback(url)) return void completeLogin(url);
    if (API_BASE && url.startsWith(`${API_BASE}/`)) {
      const u = new URL(url);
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
