// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The words of reporting and blocking on the web, in one place. The web has
// no message catalogue (the language setting runs the page through the
// browser's translator), so every string these surfaces show lives here,
// ready to move into a catalogue the day the web grows one.

import type { ReportReason, ReportStatus } from "@holons/core/moderation";

/** Each report reason, in plain words. */
export const REASON_LABELS: Record<
  ReportReason,
  { label: string; hint: string }
> = {
  spam: {
    label: "Spam",
    hint: "Ads, scams or the same thing posted over and over",
  },
  abuse: {
    label: "Harassment or hate",
    hint: "Insults, threats or attacks on someone",
  },
  sexual: { label: "Sexual content", hint: "Nudity or sexual material" },
  violence: {
    label: "Violence",
    hint: "Graphic violence or a call to hurt someone",
  },
  illegal: {
    label: "Something illegal",
    hint: "Selling or asking for something against the law",
  },
  other: { label: "Something else", hint: "Tell us in the note below" },
};

export const STATUS_LABELS: Record<ReportStatus, string> = {
  open: "Waiting",
  dismissed: "Dismissed",
  removed: "Content removed",
  blocked: "Removed, author blocked",
};

export const T = {
  report: "Report",
  reportTitle: "Report this",
  reportIntro:
    "What is wrong with it? The ambassadors of this space will look at it. It disappears from your view right away.",
  reason: "Reason",
  note: "Anything to add? (optional)",
  notePlaceholder: "What happened…",
  send: "Send report",
  sending: "Sending…",
  cancel: "Cancel",
  reported: "Thanks — reported. You won’t see it any more.",
  reportFailed: "The report could not be sent. Try again in a moment.",
  block: "Block person",
  blockTitle: (name: string) => `Block ${name}?`,
  blockBody:
    "You won’t see their posts, or their face on other cards. They won’t know. You can unblock them in Settings.",
  blockConfirm: "Block",
  blocked: (name: string) => `${name} is blocked.`,
  blockFailed:
    "Blocked on this device, but it could not be saved to your account. Try again later.",
  signInFirst: "Sign in first.",
  // Settings
  blockedPeople: "Blocked people",
  blockedHint:
    "Only you see this list. Blocked people don’t know they are blocked.",
  noneBlocked: "You haven’t blocked anyone.",
  unblock: "Unblock",
  unblocked: (name: string) => `${name} is unblocked.`,
  contact: "Contact / Report a problem",
  contactHint:
    "Something wrong, unsafe or broken? Write to us and a person will answer.",
  contactButton: "Email support",
  // Admin
  reports: "Reports",
  reportsHint:
    "Posts people in this space flagged. Only an ambassador’s answer counts.",
  noReports: "No reports waiting.",
  noReportsAtAll: "No reports.",
  showSettled: "Show settled reports",
  dismiss: "Dismiss",
  remove: "Remove content",
  removeAndBlock: "Remove and block author",
  reportedBy: "Reported by",
  author: "Posted by",
  open: "Open",
  confirmRemove: "Remove this content for everyone?",
  confirmRemoveBlock:
    "Remove this content for everyone and take the author out of this space?",
  answered: "Done.",
};
