// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// How the dashboard presents its modules: which group each belongs to, the one
// line that says what it is for, and which few earn a place in the top bar.
// The nav list itself (titles, icons, edition gating) stays in
// dashboard/sidebar/data.ts + $lib/stores/edition; this only arranges it, so
// the top bar, the "More" menu and the Home page always agree.

export type ModuleGroup = "work" | "money" | "resources" | "organization";

export const GROUPS: ReadonlyArray<{ id: ModuleGroup; title: string }> = [
  { id: "work", title: "Work" },
  { id: "money", title: "Money" },
  { id: "resources", title: "Resources" },
  { id: "organization", title: "Organization" },
];

interface ModuleMeta {
  group: ModuleGroup;
  blurb: string;
}

/** Keyed by the nav link (`/tasks`). A link not listed here lands in "organization". */
export const MODULES: Readonly<Record<string, ModuleMeta>> = {
  "/calendar": {
    group: "work",
    blurb: "Events and shifts on one shared calendar.",
  },
  "/tasks": {
    group: "work",
    blurb: "What needs doing, who is on it, and what is done.",
  },
  "/roles": { group: "work", blurb: "Who holds which responsibility." },
  "/checklists": {
    group: "work",
    blurb: "Step-by-step lists you run again and again.",
  },
  "/expenses": { group: "money", blurb: "Shared spending and who owes whom." },
  "/flows": {
    group: "money",
    blurb: "Where value comes from and how it is shared out.",
  },
  "/purchases": {
    group: "money",
    blurb: "Pool orders to reach a supplier's cheaper prices.",
  },
  "/vouchers": {
    group: "money",
    blurb: "Issue, give, redeem and swap vouchers.",
  },
  "/stock": {
    group: "resources",
    blurb: "Supplies on hand and what to reorder.",
  },
  "/shopping": {
    group: "resources",
    blurb: "One shared list of things to buy.",
  },
  "/library": { group: "resources", blurb: "Shared items people can borrow." },
  "/offers": {
    group: "resources",
    blurb: "Match what you offer with what others need.",
  },
  "/admin": {
    group: "organization",
    blurb: "Members, teams, invitations and modules.",
  },
  "/settings": {
    group: "organization",
    blurb: "Name, language, appearance and purpose.",
  },
  "/status": {
    group: "organization",
    blurb: "Contributions and how they are recognised.",
  },
  "/federation": {
    group: "organization",
    blurb: "Link with partner organizations.",
  },
  "/dna": { group: "organization", blurb: "Purpose, values and how to join." },
  "/statistics": { group: "organization", blurb: "Activity over time." },
  "/db": { group: "organization", blurb: "Raw records, for troubleshooting." },
};

/** The modules that keep a tab of their own in the top bar, in order. The rest live under "More". */
export const PRIMARY_LINKS: readonly string[] = [
  "/calendar",
  "/tasks",
  "/roles",
  "/expenses",
];

export function moduleMeta(link: string): ModuleMeta {
  return MODULES[link] ?? { group: "organization", blurb: "" };
}

/** Split nav items into the top-bar tabs and the rest, keeping each side in its given order. */
export function splitNav<T extends { link: string }>(
  items: readonly T[],
): { primary: T[]; more: T[] } {
  const primary = PRIMARY_LINKS.map((l) =>
    items.find((i) => i.link === l),
  ).filter((i): i is T => !!i);
  const more = items.filter((i) => !PRIMARY_LINKS.includes(i.link));
  return { primary, more };
}

/** Nav items arranged by group (empty groups dropped), each group in nav order. */
export function groupNav<T extends { link: string }>(
  items: readonly T[],
): Array<{
  id: ModuleGroup;
  title: string;
  items: Array<T & { blurb: string }>;
}> {
  return GROUPS.map((g) => ({
    ...g,
    items: items
      .filter((i) => moduleMeta(i.link).group === g.id)
      .map((i) => ({ ...i, blurb: moduleMeta(i.link).blurb })),
  })).filter((g) => g.items.length > 0);
}
