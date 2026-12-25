// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One press of the talk button, with the server mocked: what goes up, what is
// done with what comes back, and that requests queue instead of colliding.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { Quest } from "@holons/core/tasks";
import type { IntentCall, IntentContext } from "@holons/core/actions";

type Reply = { status?: number; body?: unknown } | Error;
const { sent, replies } = vi.hoisted(() => ({
  sent: [] as FormData[],
  replies: [] as Array<Reply | Promise<Reply>>,
}));

vi.mock("$lib/native/api", async (orig) => ({
  ...((await orig()) as object),
  apiFetch: async (_path: string, init: { body: FormData }) => {
    sent.push(init.body);
    const r = await replies.shift()!;
    if (r instanceof Error) throw r;
    return Response.json(r.body ?? {}, { status: r.status ?? 200 });
  },
}));
vi.mock("$lib/holosphere", () => ({
  getHolosphere: async () => ({ get: async () => null }),
}));
vi.mock("$lib/members", () => ({
  loadMembers: async () => [{ id: 1, first_name: "Marco" }],
}));

import { activeTab, holonId, rawLibrary, rawQuests } from "$lib/stores";
import { currentUser } from "$lib/auth";
import { discard, lastStagedTaskId, panelOpen, plan } from "./plan";
import { send } from "./turn";

const van: Quest = {
  id: "v1",
  title: "Wash the van",
  status: "ongoing",
  participants: [],
};
const says = (heard: string, ...calls: IntentCall[]): Reply => ({
  body: { heard, calls },
});
const context = (i: number): IntentContext =>
  JSON.parse(String(sent[i].get("context")));
const rows = () => get(plan).changeset.changes;

describe("one spoken request", () => {
  beforeEach(() => {
    sent.length = 0;
    replies.length = 0;
    currentUser.set({ id: 3, first_name: "Roberto" } as never);
    holonId.set(`h${Math.random()}`); // nothing remembered from the last test
    rawQuests.set([van, { ...van, id: "old", status: "completed" }]);
    rawLibrary.set([]);
    activeTab.set("tasks");
    discard();
    lastStagedTaskId.set(null);
  });

  it("goes up once, with what the speaker can see", async () => {
    replies.push(
      says("marco on the van", {
        name: "task_add_participant",
        input: { taskId: "v1", user: { name: "Marco" } },
      }),
    );
    await send({ audio: new Blob(["x"], { type: "audio/wav" }) });
    expect(sent).toHaveLength(1);
    expect(sent[0].get("audio")).toBeInstanceOf(Blob);
    expect(context(0)).toMatchObject({
      view: "tasks",
      tasks: [{ id: "v1", title: "Wash the van" }],
      members: [{ id: "1", title: "Marco" }],
    });
    expect(get(plan).heard).toBe("marco on the van");
    expect(rows()).toHaveLength(1);
  });

  it("tells the next one what is waiting and what was just said", async () => {
    replies.push(
      says("call it the bus", {
        name: "task_update",
        input: { taskId: "v1", title: "Wash the bus" },
      }),
      says("never mind", { name: "discard_proposal", input: {} }),
    );
    await send({ text: "call it the bus" });
    await send({ text: "never mind" });
    expect(context(1).pending).toHaveLength(1);
    expect(context(1).focus).toMatchObject({ id: "v1" });
    expect(context(1).earlier![0]).toMatch(/^"call it the bus": Change/);
    expect(rows()).toEqual([]);
  });

  it("two sent quickly both count, in the order they were said", async () => {
    let answer!: (r: Reply) => void;
    replies.push(
      new Promise<Reply>((r) => (answer = r)),
      says("and call it the bus", {
        name: "task_update",
        input: { taskId: "v1", title: "Wash the bus" },
      }),
    );
    const both = [send({ text: "a" }), send({ text: "b" })];
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    answer(
      says("marco on it", {
        name: "task_add_participant",
        input: { taskId: "v1", user: { name: "Marco" } },
      }),
    );
    await Promise.all(both);
    expect(rows().map((c) => c.kind)).toEqual(["participants", "update"]);
  });

  it("opens the view that answers a question, and proposes nothing", async () => {
    replies.push(
      says("what is on tomorrow", {
        name: "navigate",
        input: { view: "calendar" },
      }),
    );
    await send({ text: "what is on tomorrow" });
    expect(get(activeTab)).toBe("calendar");
    expect(get(panelOpen)).toBe(false);
  });

  it("a spoken yes accepts nothing, and says what does", async () => {
    replies.push(
      says("call it the bus", {
        name: "task_update",
        input: { taskId: "v1", title: "Bus" },
      }),
      says("yes, apply it"),
    );
    await send({ text: "call it the bus" });
    await send({ text: "yes, apply it" });
    expect(rows()).toHaveLength(1);
    expect(get(plan).notes.map((n) => n.kind)).toEqual(["waiting"]);
  });

  it("says so when there is nothing to change, or nobody spoke", async () => {
    replies.push(says("lovely weather"), says(""));
    await send({ text: "lovely weather" });
    expect(get(plan).notes.map((n) => n.kind)).toEqual(["nothing"]);
    discard();
    await send({ text: " " });
    expect(get(panelOpen)).toBe(false);
  });

  it("a failure is one note, and the next request still goes through", async () => {
    replies.push(
      new Error("offline"),
      { status: 401 },
      { status: 502, body: { error: "Busy." } },
      says("rename", {
        name: "task_update",
        input: { taskId: "v1", title: "Bus" },
      }),
    );
    const kinds: string[] = [];
    for (let i = 0; i < 3; i++) {
      await send({ text: "x" });
      kinds.push(
        get(plan)
          .notes.map((n) => n.kind + (n.message === "Busy." ? "!" : ""))
          .join(),
      );
    }
    expect(kinds).toEqual(["failed", "login", "failed!"]);
    await send({ text: "rename" });
    expect(get(plan).notes).toEqual([]);
    expect(rows()).toHaveLength(1);
  });
});
