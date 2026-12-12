// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The kiosk's side of onboarding into a holon (@holons/core/onboarding owns
// the meaning). A newcomer sees their steps and ticks their cards here; an
// ambassador switches the onboarding on, sees who is walking it and vouches for
// the cards a person can't tick alone.
//
// Who moves people on is whoever answers for the holon — its bot, for a
// Telegram group. This screen only writes what is its own to write (cards in
// the person's own holon, when the session key counts there) and then
// nudges the bot, which re-reads before acting: a nudge is never trusted.

import { get, writable } from "svelte/store";
import { writeAcceptance } from "@holons/core/holosphere";
import { holonMembers } from "@holons/core/protocol";
import {
  PROFILE_FIELDS,
  completeOwnCard,
  confirmCard,
  dealCards,
  listOnboarding,
  onboardingView,
  previewSteps,
  readOnboarding,
  readOnboardingAnswers,
  saveOnboarding,
  saveOnboardingAnswers,
  type OnboardingCardView,
  type OnboardingConfig,
  type OnboardingProfile,
  type OnboardingStep,
  type OnboardingStepView,
  type OnboardingView,
  type ProfileField,
} from "@holons/core/onboarding";
import { resolveAppName } from "./config";
import type { MessageKey } from "./i18n";
import { getHolosphere } from "./holosphere";
import { sessionSigner } from "./hubmembers";
import { sessionKeyPub } from "./sessionKey";
import { apiFetch } from "$lib/native/api";

export type {
  OnboardingCardView,
  OnboardingConfig,
  OnboardingStep,
  OnboardingStepView,
  OnboardingView,
};
export { previewSteps };

/**
 * A profile field's question in the screen's language: a known field still
 * asking its catalog question reads the translation; anything the holon
 * worded itself reads as worded.
 */
export function fieldLabel(
  f: ProfileField,
  tr: (key: MessageKey) => string,
): string {
  const known = PROFILE_FIELDS.find((k) => k.key === f.key);
  return known && (!f.label || f.label === known.label)
    ? tr(`onb.field.${f.key}` as MessageKey)
    : f.label;
}

/**
 * The hues of the strand, one per step in order — the palette a DNA page
 * colours its genes with (gold, terracotta, rose, green, teal, sage, plum,
 * slate). A hue is a ground: as text it is mixed into the ink, never raw.
 */
const STRAND_HUES = [
  "#d6a15b",
  "#c9774f",
  "#a8606f",
  "#4a9d5f",
  "#3f8a8c",
  "#7b9e6b",
  "#8e6c8a",
  "#5f7590",
] as const;

/** The hue of the step at `index` (0-based); the palette repeats. */
export const stepHue = (index: number): string =>
  STRAND_HUES[Math.max(0, index) % STRAND_HUES.length];

/** Where the session key stands with a holon's onboarding. */
export type MyOnboarding =
  | { state: "nokey" }
  | { state: "off"; config: OnboardingConfig }
  | { state: "linked"; config: OnboardingConfig }
  | { state: "none"; config: OnboardingConfig }
  /** The holon's admins (or its bot) said no to the request. */
  | { state: "declined"; config: OnboardingConfig }
  | {
      state: "walking";
      config: OnboardingConfig;
      view: OnboardingView;
      /** The session key counts in the person's holon: cards are ticked here. */
      canTick: boolean;
      profile: OnboardingProfile | null;
    };

/** The session key's onboarding as last read, with the holon it is for. */
export const myOnboarding = writable<{
  holon: string;
  mine: MyOnboarding;
} | null>(null);

/**
 * The session key's onboarding in `holon`. Deals the current step's cards
 * into the person's holon when this key may write there (a key's own holon:
 * the bot cannot).
 */
export async function loadMyOnboarding(holon: string): Promise<MyOnboarding> {
  const pub = get(sessionKeyPub);
  if (!pub) return { state: "nokey" };
  const hs = await getHolosphere();
  const config = await readOnboarding(hs, holon);
  if ((await holonMembers(hs, holon)).has(pub))
    return { state: "linked", config };
  const view = await onboardingView(hs, holon, pub);
  if (!view) return { state: config.enabled ? "none" : "off", config };
  if (view.status === "approved") return { state: "linked", config };
  if (view.status === "declined") return { state: "declined", config };
  const canTick = (await writeAcceptance(hs, view.home)).status !== "held";
  const step = config.steps.find((s) => s.id === view.step);
  if (canTick && step && view.status === "pending")
    await dealCards(hs, holon, view.home, step, { name: view.name });
  return {
    state: "walking",
    config,
    view,
    canTick,
    // The profile, with the sealed answers to this holon's own questions.
    profile: await readOnboardingAnswers(hs, view.home, holon),
  };
}

/** Ask the bot to re-read this person's onboarding. Best-effort. */
export async function nudge(holon: string): Promise<void> {
  const pubkey = get(sessionKeyPub);
  if (!pubkey) return;
  try {
    await apiFetch("/api/onboarding/nudge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ holon, pubkey }),
    });
  } catch {
    /* the bot's sweep catches it */
  }
}

/** Tick one of the person's own cards, then nudge. */
export async function tickCard(
  view: OnboardingView,
  card: OnboardingCardView,
): Promise<void> {
  const hs = await getHolosphere();
  await completeOwnCard(hs, view, card);
  await nudge(view.holon);
}

/**
 * Keep what the person answered on a profile card (their own holon): the
 * shared fields on their profile, the holon's own questions sealed for the
 * holon's admins. Then nudge.
 */
export async function saveMyProfile(
  view: OnboardingView,
  fields: readonly ProfileField[],
  values: Record<string, string | string[]>,
): Promise<void> {
  const hs = await getHolosphere();
  await saveOnboardingAnswers(hs, view.home, view.holon, fields, values);
  await nudge(view.holon);
}

// ── The ambassador's side ──────────────────────────────────────────────────

export async function loadOnboardingAmbassador(
  holon: string,
): Promise<{ config: OnboardingConfig; people: OnboardingView[] }> {
  const hs = await getHolosphere();
  const [config, people] = await Promise.all([
    readOnboarding(hs, holon),
    listOnboarding(hs, holon),
  ]);
  return { config, people };
}

/** Switch the holon's onboarding on or off, keeping its steps. */
export async function setOnboardingEnabled(
  holon: string,
  enabled: boolean,
): Promise<OnboardingConfig> {
  const hs = await getHolosphere();
  const config = await readOnboarding(hs, holon);
  return saveOnboarding(hs, holon, { ...config, enabled });
}

/** Save the holon's steps as an ambassador edited them, keeping on/off as is. */
export async function saveOnboardingSteps(
  holon: string,
  steps: OnboardingStep[],
): Promise<OnboardingConfig> {
  const hs = await getHolosphere();
  const config = await readOnboarding(hs, holon);
  return saveOnboarding(hs, holon, { ...config, steps });
}

/** Vouch for an ambassador card; the key is linked when that was the last one. */
export async function confirmOnboardingCard(
  holon: string,
  view: OnboardingView,
  card: OnboardingCardView,
): Promise<boolean> {
  const hs = await getHolosphere();
  const result = await confirmCard(hs, holon, view.pubkey, card.step, card.id, {
    signer: sessionSigner(),
    appName: resolveAppName(),
  });
  if (!result) return false;
  // The person's next cards may be the bot's to deal (a Telegram holon).
  void apiFetch("/api/onboarding/nudge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ holon, pubkey: view.pubkey }),
  }).catch(() => {});
  return true;
}
