// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Hubs Network — the kiosk (community edition) as an iOS/Android app.
// The app ships the static SPA (`pnpm cap:build` → build-native/); nothing is
// served remotely. Its /api/* calls go to https://hubs.network
// (VITE_API_BASE, src/lib/native/api.ts), whose routes answer CORS for the
// app origins and read the session as a bearer token (hooks.server.ts).
import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "it.rigenerativa.hubsnetwork",
  appName: "Hubs Network",
  webDir: "build-native",
  ios: {
    contentInset: "never",
    scheme: "Hubs Network",
    limitsNavigationsToAppBoundDomains: false,
  },
  android: {
    // What shows behind the web view until the page has painted.
    backgroundColor: "#f7f4ec",
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: true,
      launchShowDuration: 1500,
      backgroundColor: "#0e6b66",
      showSpinner: false,
    },
    // Over the page: the page keeps clear of the notch with
    // env(safe-area-inset-*); its text follows the palette (native/platform).
    StatusBar: { style: "DEFAULT", overlaysWebView: true },
    Keyboard: { resize: "native" },
    // Android draws edge to edge like the iPhone.
    SystemBars: { initialViewportFitValueHint: "cover" },
  },
};

export default config;
