// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { gettingStartedSteps, progress } from "./gettingStarted";
import { groupNav, moduleMeta, splitNav } from "./modules";

const base = {
  isOrg: true,
  isPersonal: false,
  members: 1,
  invites: 0,
  tasks: 0,
  events: 0,
  hasPurpose: false,
  purposeEditable: true,
};

describe("gettingStartedSteps", () => {
  it("leads a personal space to create an organization first", () => {
    const steps = gettingStartedSteps({
      ...base,
      isOrg: false,
      isPersonal: true,
    });
    expect(steps.map((s) => s.id)).toEqual(["org", "task", "event"]);
    expect(steps[0].done).toBe(false);
  });

  it("does not offer to found an organization from a shared space", () => {
    const steps = gettingStartedSteps({ ...base, isOrg: false });
    expect(steps[0].id).toBe("invite");
    expect(steps[0].href).toBe("/settings?tab=members");
  });

  it("ticks steps off from facts, not clicks", () => {
    const steps = gettingStartedSteps({ ...base, invites: 1, tasks: 3 });
    const done = Object.fromEntries(steps.map((s) => [s.id, s.done]));
    expect(done).toEqual({
      invite: true,
      task: true,
      event: false,
      purpose: false,
    });
  });

  it("leaves the purpose step out where the DNA editor is off", () => {
    expect(
      gettingStartedSteps({ ...base, purposeEditable: false }).map((s) => s.id),
    ).toEqual(["invite", "task", "event"]);
  });

  it("counts a second member as an invited team", () => {
    expect(gettingStartedSteps({ ...base, members: 2 })[0].done).toBe(true);
  });

  it("reports progress and completion", () => {
    const all = gettingStartedSteps({
      ...base,
      members: 3,
      tasks: 1,
      events: 1,
      hasPurpose: true,
    });
    expect(progress(all)).toEqual({ done: 4, total: 4, complete: true });
    expect(progress(gettingStartedSteps(base)).complete).toBe(false);
  });
});

describe("module arrangement", () => {
  const nav = [
    "/settings",
    "/tasks",
    "/stock",
    "/calendar",
    "/expenses",
    "/roles",
    "/unknown",
  ].map((link) => ({ link, title: link }));

  it("keeps the primary tabs in their fixed order and the rest in nav order", () => {
    const { primary, more } = splitNav(nav);
    expect(primary.map((i) => i.link)).toEqual([
      "/calendar",
      "/tasks",
      "/roles",
      "/expenses",
    ]);
    expect(more.map((i) => i.link)).toEqual([
      "/settings",
      "/stock",
      "/unknown",
    ]);
  });

  it("drops primary tabs the edition turned off", () => {
    expect(
      splitNav(nav.filter((i) => i.link !== "/roles")).primary.map(
        (i) => i.link,
      ),
    ).toEqual(["/calendar", "/tasks", "/expenses"]);
  });

  it("groups modules with their blurb and drops empty groups", () => {
    const groups = groupNav(nav);
    expect(groups.map((g) => g.id)).toEqual([
      "work",
      "money",
      "resources",
      "organization",
    ]);
    expect(groups[0].items.map((i) => i.link)).toEqual([
      "/tasks",
      "/calendar",
      "/roles",
    ]);
    expect(groups[0].items[0].blurb).toMatch(/needs doing/);
    expect(groupNav([{ link: "/tasks" }]).map((g) => g.id)).toEqual(["work"]);
  });

  it("files an unknown module under organization", () => {
    expect(moduleMeta("/unknown").group).toBe("organization");
  });
});
