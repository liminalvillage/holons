// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Holons — the dashboard (Business edition) as an iOS/Android app.
// The app ships the static SPA (`pnpm cap:build` → build-native/); nothing is
// served remotely. Its /api/* calls go to https://dashboard.holons.io
// (VITE_API_BASE, src/lib/native/api.ts), whose routes answer CORS for the
// app origins and read the session as a bearer token (hooks.server.ts).
import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "it.rigenerativa.holons",
  appName: "Holons",
  webDir: "build-native",
  ios: {
    contentInset: "never",
    scheme: "Holons",
    limitsNavigationsToAppBoundDomains: false,
  },
  android: {
    // What shows behind the web view until the page has painted.
    backgroundColor: "#1f2937",
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: true,
      launchShowDuration: 1500,
      backgroundColor: "#1f2937",
      showSpinner: false,
    },
    // Over the page, light text on the dark chrome; the page pads itself
    // clear of the notch (src/lib/native/platform.ts).
    StatusBar: { style: "DARK", overlaysWebView: true },
    Keyboard: { resize: "native" },
    // Android draws edge to edge like the iPhone.
    SystemBars: { initialViewportFitValueHint: "cover" },
  },
};

export default config;
