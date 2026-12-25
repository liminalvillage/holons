// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The proposals end to end, with the kiosk's I/O mocked: a request becomes
// previewed rows and nothing is written; a follow-up refines them; the person
// corrects, drops or accepts each one, and only what was accepted goes out
// through the kiosk's ports.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { Quest } from "@holons/core/tasks";
import { localFieldsToStored, toLocalTimeField } from "@holons/core/datetime";

const { db, put, refresh, complete, book, credit } = vi.hoisted(() => {
  const db: Record<string, Quest> = {};
  return {
    db,
    put: vi.fn(async (_lens: string, rec: Quest) => {
      db[String(rec.id)] = rec;
      return true;
    }),
    refresh: vi.fn(async (..._args: unknown[]) => {}),
    complete: vi.fn(async () => ({ ok: true, actions: 1, expenses: 0 })),
    book: vi.fn(
      async (..._args: unknown[]): Promise<Record<string, unknown>> => ({
        ok: true,
        item: { id: "d1" },
      }),
    ),
    credit: vi.fn(async (..._args: unknown[]) => {}),
  };
});

vi.mock("$lib/holosphere", () => ({
  getHolosphere: async () => ({
    get: async (_h: string, _l: string, key: string) => db[key] ?? null,
  }),
  getWriter: async () => ({ put }),
  getLibraryDb: async () => ({}),
}));
vi.mock("$lib/members", () => ({
  loadMembers: async () => [
    { id: 1, first_name: "Marco", last_name: "Rossi" },
    { id: 2, first_name: "Marco", last_name: "Bianchi" },
    { id: 3, first_name: "Roberto" },
    { id: 4, first_name: "Anna" },
  ],
}));
vi.mock("$lib/membership", () => ({
  person: (u: { id: string | number; first_name?: string }) => ({
    id: u.id,
    first_name: u.first_name,
  }),
  refreshQuestMessages: refresh,
}));
vi.mock("$lib/complete", () => ({ recordCompletion: complete }));
vi.mock("@holons/core/library", async (orig) => ({
  ...((await orig()) as object),
  bookItem: book,
  recordBorrowAccounting: credit,
}));

import { holonId, rawLibrary, rawQuests, selection } from "$lib/stores";
import { currentUser } from "$lib/auth";
import {
  accept,
  amend,
  choose,
  discard,
  discardTitled,
  lastStagedTaskId,
  openQuests,
  panelOpen,
  pendingLines,
  plan,
  propose,
  setPeople,
  waiting,
} from "./plan";

const kitchen: Quest = {
  id: "k1",
  title: "Clean the kitchen",
  status: "ongoing",
  participants: [],
  when: localFieldsToStored("2030-09-10", "10:00")!,
  ends: localFieldsToStored("2030-09-10", "11:30")!,
};
const van: Quest = {
  id: "v1",
  title: "Wash the van",
  status: "ongoing",
  participants: [],
};

const rows = () => get(plan).changeset.changes;
const notes = () => get(plan).notes;
const ask = (name: string, input: Record<string, unknown>, heard = "") =>
  propose({ name, input }, heard);

describe("voice proposals", () => {
  beforeEach(() => {
    for (const k of Object.keys(db)) delete db[k];
    db.k1 = kitchen;
    db.v1 = van;
    for (const m of [put, refresh, complete, book, credit]) m.mockClear();
    currentUser.set({ id: 3, first_name: "Roberto" } as never);
    holonId.set("h");
    rawQuests.set([kitchen, van]);
    rawLibrary.set([
      { id: "d1", description: "Cordless drill", bookings: [] } as never,
    ]);
    selection.set({ kind: "task", quest: kitchen });
    discard();
    lastStagedTaskId.set(null);
  });

  it("shows two rows for two things asked, and writes nothing", async () => {
    const said = "add anna and move it to 2pm";
    await ask("task_add_participant", { user: { name: "Anna" } }, said);
    await ask("task_update", { time: "14:00" }, said);

    expect(pendingLines()).toEqual([
      'k1 | Add Anna to "Clean the kitchen"',
      'k1 | Change "Clean the kitchen": schedule 2030-09-10 10:00–11:30 → 2030-09-10 14:00–15:30',
    ]);
    expect(get(panelOpen)).toBe(true);
    expect(get(waiting)).toBe(2);
    expect(put).not.toHaveBeenCalled();
    // The next request sees the tasks as they will be.
    const k = openQuests().find((q) => q.id === "k1")!;
    expect(k.participants).toHaveLength(1);
    expect(toLocalTimeField(k.when)).toBe("14:00");
  });

  it("a follow-up replaces the value instead of adding a row", async () => {
    await ask("task_update", { taskId: "k1", time: "14:00" }, "kitchen at 2");
    await ask("task_update", { time: "15:00" }, "actually 3");
    expect(rows()).toHaveLength(1);
    expect(rows()[0].diff[0].after).toBe("2030-09-10 15:00–16:30");
  });

  it("accepts one row and leaves the other waiting", async () => {
    await ask("task_add_participant", { taskId: "v1", user: { name: "Anna" } });
    await ask("task_update", { taskId: "v1", title: "Wash the bus" });
    const [people, rename] = rows();

    await accept(people.id);
    expect(put).toHaveBeenCalledTimes(1);
    expect(db.v1.participants!.map((p) => String(p.id))).toEqual(["4"]);
    expect(db.v1.title).toBe("Wash the van");
    // Anna's messages re-render, asked for by the speaker.
    expect(refresh).toHaveBeenCalledWith(
      expect.objectContaining({
        questId: "v1",
        user: expect.objectContaining({ id: 3 }),
      }),
    );
    expect(rows().map((c) => c.id)).toEqual([rename.id]);
    expect(get(panelOpen)).toBe(true);

    await accept();
    expect(db.v1.title).toBe("Wash the bus");
    expect(get(panelOpen)).toBe(false);
  });

  it("keeps a row that could not be saved, saying why", async () => {
    await ask("task_update", { taskId: "v1", title: "Wash the bus" });
    put.mockResolvedValueOnce(false);
    await accept();
    expect(rows()).toHaveLength(1);
    expect(get(plan).errors[rows()[0].id]).toBeTruthy();
    expect(get(plan).applying.size).toBe(0);
  });

  it("lets the person correct a proposal before accepting it", async () => {
    await ask("task_create", { title: "Fix gate", date: "2030-09-12" });
    const [c] = rows();
    amend(c.id, { title: "Fix the gate" });
    await setPeople(
      rows()[0],
      "participant",
      [],
      [{ id: 4, first_name: "Anna" }],
    );
    expect(rows()).toHaveLength(1);
    await accept();
    const [saved] = put.mock.calls.map((x) => x[1]);
    expect(saved).toMatchObject({
      title: "Fix the gate",
      participants: [{ id: 4 }],
    });
  });

  it("asks who, and goes on with the one tapped", async () => {
    await ask(
      "task_add_participant",
      { taskId: "v1", user: { name: "Marco" } },
      "add marco to the van",
    );
    expect(rows()).toEqual([]);
    const [note] = notes();
    expect(note).toMatchObject({ kind: "choose", field: "user" });
    await choose(note, "2");
    expect(notes()).toEqual([]);
    expect(pendingLines()).toEqual([
      'v1 | Add Marco Bianchi to "Wash the van"',
    ]);
  });

  it("accepting the rest leaves an open question open", async () => {
    await ask("task_complete", { taskId: "k1" });
    await ask("task_add_participant", {
      taskId: "v1",
      user: { name: "Marco" },
    });
    await ask("task_add_participant", { taskId: "v1", user: { name: "Zoe" } });
    await accept();
    expect(notes().map((n) => n.kind)).toEqual(["choose"]);
    expect(get(panelOpen)).toBe(true);
  });

  it("asks which task once, however many changes hang on it", async () => {
    const taskIds = ["k1", "v1"];
    await ask("task_update", { taskIds, time: "14:00", date: "2030-09-11" });
    await ask("task_add_participant", { taskIds, user: { name: "Anna" } });
    expect(notes()).toHaveLength(1);
    await choose(notes()[0], "v1");
    expect(rows().map((c) => [c.localId, c.kind])).toEqual([
      ["v1", "update"],
      ["v1", "participants"],
    ]);
  });

  it("says why nothing changed", async () => {
    await ask("task_add_participant", { taskId: "v1", user: { name: "Zoe" } });
    await ask("task_add_host", { taskId: "v1", user: { name: "Anna" } });
    expect(notes().map((n) => n.kind)).toEqual(["missing", "not_event"]);
    currentUser.set(null);
    await ask("task_update", { taskId: "v1", title: "Bus" });
    expect(notes().at(-1)!.kind).toBe("login");
    expect(rows()).toEqual([]);
  });

  it("a refusal on a card still being created is not swallowed", async () => {
    await ask("task_create", { title: "Film night", date: "2030-09-12" });
    await ask("task_add_host", {
      taskRef: "Film night",
      user: { name: "Anna" },
    });
    expect(notes().map((n) => n.kind)).toEqual(["not_event"]);
  });

  it("the same request twice is one row and no complaint", async () => {
    for (let i = 0; i < 2; i++)
      await ask("task_add_participant", {
        taskId: "v1",
        user: { name: "Anna" },
      });
    expect(rows()).toHaveLength(1);
    expect(notes()).toEqual([]);
  });

  it("completes through the kiosk's accounting flow", async () => {
    await ask("task_complete", { taskId: "v1" }, "the van is done");
    await accept();
    expect(complete).toHaveBeenCalledWith(
      "h",
      expect.objectContaining({ id: "v1" }),
      3,
    );
    expect(put).not.toHaveBeenCalled();
  });

  it("borrows through the lending flow, credits included", async () => {
    await ask("library_borrow", {
      itemId: "d1",
      start: "2030-01-01",
      end: "2030-01-03",
    });
    expect(rows()[0]).toMatchObject({ kind: "loan", title: "Cordless drill" });
    book.mockResolvedValueOnce({ ok: false, reason: "overlaps" });
    await accept();
    expect(get(plan).errors[rows()[0].id]).toBe("overlaps");
    expect(credit).not.toHaveBeenCalled();
    await accept();
    expect(credit).toHaveBeenCalledTimes(1);
    expect(rows()).toEqual([]);
  });

  it("drops one, the one named, or all", async () => {
    await ask("task_update", { taskId: "k1", time: "14:00" });
    await ask("task_update", { taskId: "v1", title: "Bus" });
    await ask("task_complete", { taskId: "v1" });
    expect(discardTitled("kitchen")).toBe(1);
    discard(rows()[0].id);
    expect(rows()).toHaveLength(1);
    discard();
    expect(rows()).toEqual([]);
    expect(get(panelOpen)).toBe(false);
  });

  it("belongs to the person and the holon it was made for", async () => {
    await ask("task_update", { taskId: "v1", title: "Bus" });
    currentUser.set({ id: 4, first_name: "Anna" } as never);
    expect(rows()).toEqual([]);
  });

  it("looks past finished chores with the same title", async () => {
    rawQuests.set([kitchen, van, { ...van, id: "old", status: "completed" }]);
    await ask(
      "task_complete",
      { taskRef: "Wash the van" },
      "the van is washed",
    );
    expect(rows().map((c) => c.localId)).toEqual(["v1"]);
  });

  it("folds when nobody touches it, and turns the screen loose", async () => {
    vi.useFakeTimers();
    try {
      await ask("task_update", { taskId: "v1", title: "Bus" });
      vi.advanceTimersByTime(121_000);
      expect(get(panelOpen)).toBe(false);
      expect(get(waiting)).toBe(1);
      discard();
      await ask("task_add_host", { taskId: "v1", user: { name: "Anna" } });
      expect(get(panelOpen)).toBe(true);
      vi.advanceTimersByTime(9_000);
      expect(get(panelOpen)).toBe(false);
      expect(notes()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
