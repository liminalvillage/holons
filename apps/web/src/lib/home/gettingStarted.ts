// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The Home page's "Get started" list: a handful of first steps, each ticked
// off by what is already true of the space (not by clicks), so it stays right
// across devices and for people who did the step somewhere else.

export interface StartFacts {
  /** The space is an organization (core/org record). */
  isOrg: boolean;
  /** The viewer's own space (their key or Telegram id), not one they share. */
  isPersonal: boolean;
  /** People seated in the organization, the viewer included. */
  members: number;
  /** Invitations sent (any state). */
  invites: number;
  tasks: number;
  events: number;
  hasPurpose: boolean;
  /** Purpose is written in the DNA editor; the step only shows where that module is on. */
  purposeEditable: boolean;
}

export interface StartStep {
  id: "org" | "invite" | "task" | "event" | "purpose";
  title: string;
  detail: string;
  /** Link relative to the space (`/tasks`); empty for a step done in place. */
  href: string;
  action: string;
  done: boolean;
}

export function gettingStartedSteps(f: StartFacts): StartStep[] {
  const task: StartStep = {
    id: "task",
    title: "Add your first task",
    detail: "Write down something that needs doing and who could take it.",
    href: "/tasks",
    action: "Open Tasks",
    done: f.tasks > 0,
  };
  const event: StartStep = {
    id: "event",
    title: "Put something on the calendar",
    detail: "A meeting, a shift or a deadline everyone should see.",
    href: "/calendar",
    action: "Open Schedule",
    done: f.events > 0,
  };
  if (f.isPersonal && !f.isOrg) {
    return [
      {
        id: "org",
        title: "Create your organization",
        detail:
          "Your team works together in an organization. This personal space is just for you.",
        href: "",
        action: "Create",
        done: false,
      },
      task,
      event,
    ];
  }
  const steps: StartStep[] = [
    {
      id: "invite",
      title: "Invite your team",
      detail:
        "Send an invitation link so colleagues can join and see the same work.",
      // Organizations invite from Admin; a shared space that is not one links members in Settings.
      href: f.isOrg ? "/admin" : "/settings?tab=members",
      action: "Invite people",
      done: f.members > 1 || f.invites > 0,
    },
    task,
    event,
  ];
  if (f.purposeEditable) {
    steps.push({
      id: "purpose",
      title: "Say what you are here for",
      detail:
        "A sentence or two on your purpose helps new members find their way.",
      href: "/settings?tab=purpose",
      action: "Write purpose",
      done: f.hasPurpose,
    });
  }
  return steps;
}

export function progress(steps: readonly StartStep[]): {
  done: number;
  total: number;
  complete: boolean;
} {
  const done = steps.filter((s) => s.done).length;
  return {
    done,
    total: steps.length,
    complete: steps.length > 0 && done === steps.length,
  };
}
