// SPDX-License-Identifier: AGPL-3.0-or-later
// Where a dropped card lands: an hour slot sets the time, a day cell keeps
// the time the card had, and an undated card dropped on a day is all-day.
import { describe, expect, it } from "vitest";
import { parseInstant } from "@holons/core/datetime";
import type { Quest } from "@holons/core/tasks";
import {
  dropTiming,
  dropWhen,
  isoDay,
  resizeTiming,
  sameTiming,
} from "./schedule";

const q = (fields: Partial<Quest> = {}): Quest =>
  ({ id: "t1", title: "Fix the gate", type: "task", ...fields }) as Quest;

describe("dropWhen", () => {
  it("puts an hour-slot drop at that local time", () => {
    const when = dropWhen(q(), "2026-12-19", 14 * 60 + 30);
    const d = parseInstant(when)!;
    expect(isoDay(d)).toBe("2026-12-19");
    expect([d.getHours(), d.getMinutes()]).toEqual([14, 30]);
  });

  it("keeps a timed card's clock on a day drop", () => {
    const start = new Date(2026, 11, 10, 9, 15).toISOString();
    const d = parseInstant(dropWhen(q({ when: start }), "2026-12-19", null))!;
    expect(isoDay(d)).toBe("2026-12-19");
    expect([d.getHours(), d.getMinutes()]).toEqual([9, 15]);
  });

  it("takes the clock away on an all-day strip", () => {
    const start = new Date(2026, 11, 10, 9, 15).toISOString();
    expect(dropWhen(q({ when: start }), "2026-12-19", "allDay")).toBe(
      "2026-12-19",
    );
  });

  it("makes an undated card all-day on a day drop", () => {
    expect(dropWhen(q(), "2026-12-19", null)).toBe("2026-12-19");
  });
});

describe("dropTiming", () => {
  it("schedules an undated task", () => {
    const timing = dropTiming(q({ when: "" }), "2026-12-19", 9 * 60);
    expect(parseInstant(String(timing?.when))?.getHours()).toBe(9);
    expect(timing?.ends).toBe("");
  });

  it("carries a timed span's length along", () => {
    const start = new Date(2026, 11, 10, 9, 0);
    const end = new Date(2026, 11, 10, 10, 30);
    const timing = dropTiming(
      q({ when: start.toISOString(), ends: end.toISOString() }),
      "2026-12-19",
      13 * 60,
    )!;
    const s = parseInstant(String(timing.when))!;
    const e = parseInstant(String(timing.ends))!;
    expect(e.getTime() - s.getTime()).toBe(90 * 60_000);
  });
});

describe("resizeTiming", () => {
  it("sets the end that many minutes after the start", () => {
    const start = new Date(2026, 11, 19, 10, 30);
    const timing = resizeTiming(q({ when: start.toISOString() }), 75)!;
    const end = parseInstant(String(timing.ends))!;
    expect(end.getTime() - start.getTime()).toBe(75 * 60_000);
  });

  it("has nothing to stretch on an undated card", () => {
    expect(resizeTiming(q({ when: "" }), 60)).toBeNull();
  });
});

describe("sameTiming", () => {
  it("sees the same instant in another spelling", () => {
    const d = new Date(2026, 11, 19, 10, 30);
    const stored = d.toISOString();
    const respelled = stored.replace(".000Z", "Z");
    expect(sameTiming(q({ when: stored }), { when: respelled })).toBe(true);
  });

  it("sees a move", () => {
    const d = new Date(2026, 11, 19, 10, 30);
    const later = new Date(2026, 11, 19, 11, 0);
    expect(
      sameTiming(q({ when: d.toISOString() }), { when: later.toISOString() }),
    ).toBe(false);
  });
});
