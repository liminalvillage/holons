// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The store kit's demo hub, written INTO THE PAGE's own local HoloSphere
// store. It runs inside the kiosk (injected by kiosk.mjs) on a dev server
// started with dead relays and a scratch namespace, in a browser whose DNS
// resolves nothing but localhost: nothing here can reach a relay. Every
// person, hub and record is fictional.
//
// It goes through the app's real write path (hs.put + core's own record
// builders), so the derived lenses (REA ledger, names, federation chips) are
// what the app itself would compute.

const DAY = 86400000;

export const HUB = "-1009990001234"; // Sunfield Commons (fictional)
export const PARTNER = "-1009990005678"; // Riverbend Makers (fictional)
export const PARTNER2 = "-1009990009012"; // Hilltop Food Co-op (fictional)

export const PEOPLE = [
  ["900000001", "Maya", "Okafor"],
  ["900000002", "Luca", "Moretti"],
  ["900000003", "Ines", "Duarte"],
  ["900000004", "Tom", "Becker"],
  ["900000005", "Aiko", "Tanaka"],
  ["900000006", "Sam", "Rivera"],
  ["900000007", "Nora", "Lind"],
  ["900000008", "Kofi", "Mensah"],
  ["900000009", "Elena", "Costa"],
  ["900000010", "Jonas", "Weber"],
  ["900000011", "Priya", "Nair"],
  ["900000012", "Omar", "Haddad"],
];
const P = Object.fromEntries(
  PEOPLE.map(([id, f, l]) => [
    f,
    { id, first_name: f, last_name: l, firstName: f, lastName: l },
  ]),
);
const ppl = (...names) =>
  names.map((n) => ({
    id: P[n].id,
    first_name: P[n].first_name,
    last_name: P[n].last_name,
  }));

function coreBase() {
  const hit = performance
    .getEntriesByType("resource")
    .map((r) => r.name)
    .find((n) => n.includes("/packages/core/dist/"));
  if (!hit) throw new Error("core modules not loaded yet");
  return hit.slice(
    0,
    hit.indexOf("/packages/core/dist/") + "/packages/core/dist/".length,
  );
}

const pad = (n) => String(n).padStart(2, "0");
const localDay = (d) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Local wall-clock ISO with offset, `days` from today at hh:mm. */
function at(days, hh, mm = 0) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hh, mm, 0, 0);
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return `${localDay(d)}T${pad(hh)}:${pad(mm)}:00${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}
const dayOff = (days) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return localDay(d);
};
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

export async function seed(hs, coreDist) {
  const base = coreDist || coreBase();
  const [offers, needs, inv] = await Promise.all([
    import(base + "offers/index.js"),
    import(base + "needs/index.js"),
    import(base + "inventory/index.js"),
  ]);
  const puts = [];
  const put = (h, lens, v) => puts.push(hs.put(h, lens, v));

  // ── Who's who: the hub, its partners and their people ──────────────────
  put(HUB, "settings", { id: HUB, name: "Sunfield Commons", language: "en" });
  put(PARTNER, "settings", { id: PARTNER, name: "Riverbend Makers" });
  put(PARTNER2, "settings", { id: PARTNER2, name: "Hilltop Food Co-op" });
  for (const [id, f, l] of PEOPLE)
    put(HUB, "users", { id, first_name: f, last_name: l });

  // ── Tasks: the wall of sticky notes ────────────────────────────────────
  const task = (id, title, o = {}) =>
    put(HUB, "quests", {
      id,
      title,
      type: "task",
      status: "ongoing",
      participants: [],
      appreciation: [],
      created: ago(o.age ?? 3),
      initiator: P[o.by ?? "Maya"],
      ...o.rec,
    });
  task("t-greenhouse", "Fix the greenhouse door", {
    age: 2,
    by: "Tom",
    rec: {
      category: "garden",
      participants: ppl("Tom", "Kofi"),
      appreciation: ppl("Maya", "Ines", "Aiko", "Nora", "Sam"),
      priority: "high",
      dueDate: dayOff(2),
      description:
        "The hinge on the north door snapped in the storm. Spare hinges are in the workshop.",
    },
  });
  task("t-seeds", "Build a seed-library shelf", {
    age: 6,
    by: "Ines",
    rec: {
      category: "workshop",
      participants: ppl("Ines", "Jonas"),
      appreciation: ppl("Maya", "Elena", "Priya", "Omar"),
      dependencies: ["t-wood"],
    },
  });
  task("t-wood", "Collect reclaimed wood from Riverbend", {
    age: 7,
    by: "Jonas",
    rec: {
      category: "workshop",
      participants: ppl("Jonas"),
      appreciation: ppl("Ines", "Tom"),
      dueDate: dayOff(1),
    },
  });
  task("t-festival", "Plan the winter solstice party", {
    age: 1,
    by: "Elena",
    rec: {
      category: "events",
      participants: ppl("Elena", "Aiko", "Sam", "Priya"),
      appreciation: ppl("Maya", "Luca", "Tom", "Ines", "Nora", "Kofi", "Omar"),
      dueDate: dayOff(18),
    },
  });
  task("t-lights", "Hang lights in the courtyard", {
    age: 1,
    by: "Sam",
    rec: {
      category: "events",
      participants: ppl("Sam"),
      appreciation: ppl("Elena", "Aiko"),
      dependencies: ["t-festival"],
    },
  });
  task("t-compost", "Turn the compost bays", {
    age: 4,
    by: "Kofi",
    rec: {
      category: "garden",
      participants: ppl("Kofi", "Nora"),
      appreciation: ppl("Tom", "Maya", "Ines"),
      frequency: "weekly",
      when: dayOff(1),
    },
  });
  task("t-guide", "Write the welcome guide for newcomers", {
    age: 9,
    by: "Nora",
    rec: {
      category: "community",
      participants: ppl("Nora", "Maya"),
      appreciation: ppl("Luca", "Omar", "Priya", "Jonas"),
      description:
        "One page: house rules, the tool library, how to join a shift.",
    },
  });
  task("t-bike", "Service the cargo bike brakes", {
    age: 3,
    by: "Luca",
    rec: {
      category: "repair",
      participants: ppl("Luca"),
      appreciation: ppl("Sam"),
      priority: "medium",
    },
  });
  task("t-rain", "Install a rain barrel at the workshop", {
    age: 5,
    by: "Omar",
    rec: {
      category: "garden",
      participants: [],
      appreciation: ppl("Kofi", "Nora", "Tom"),
    },
  });
  task("t-paint", "Paint the community room", {
    age: 12,
    by: "Priya",
    rec: {
      category: "house",
      participants: ppl("Priya", "Aiko", "Omar"),
      appreciation: ppl("Elena", "Ines"),
      dependencies: ["t-plaster"],
    },
  });
  task("t-plaster", "Patch the plaster first", {
    age: 12,
    by: "Priya",
    rec: {
      category: "house",
      participants: ppl("Omar"),
      appreciation: ppl("Priya"),
    },
  });
  task("t-wifi", "Extend the wifi to the garden", {
    age: 2,
    by: "Jonas",
    rec: {
      category: "house",
      participants: [],
      appreciation: ppl("Aiko", "Sam", "Luca", "Maya"),
    },
  });
  task("t-honey", "Label the honey jars", {
    age: 0,
    by: "Aiko",
    rec: {
      category: "kitchen",
      participants: ppl("Aiko"),
      appreciation: ppl("Kofi"),
    },
  });
  task("t-done1", "Clean the gutters", {
    age: 10,
    by: "Tom",
    rec: {
      status: "completed",
      participants: ppl("Tom", "Luca"),
      appreciation: ppl("Maya", "Ines"),
    },
  });

  // ── Events: the calendar ───────────────────────────────────────────────
  const ev = (id, title, when, ends, o = {}) =>
    put(HUB, "quests", {
      id,
      title,
      type: "event",
      status: "scheduled",
      when,
      ends,
      participants: [],
      appreciation: [],
      created: ago(8),
      initiator: P[o.by ?? "Elena"],
      ...o.rec,
    });
  ev("e-dinner", "Community dinner", at(1, 19), at(1, 22), {
    rec: {
      location: "Common house",
      category: "food",
      participants: ppl(
        "Elena",
        "Maya",
        "Luca",
        "Kofi",
        "Aiko",
        "Sam",
        "Priya",
      ),
      appreciation: ppl("Nora", "Tom", "Omar"),
    },
  });
  ev("e-repair", "Repair café", at(3, 10), at(3, 13), {
    by: "Luca",
    rec: {
      location: "Workshop",
      category: "repair",
      participants: ppl("Luca", "Tom", "Jonas"),
      appreciation: ppl("Ines", "Maya"),
    },
  });
  ev("e-garden", "Garden workday", at(5, 9), at(5, 12), {
    by: "Kofi",
    rec: {
      location: "Greenhouse",
      category: "garden",
      participants: ppl("Kofi", "Nora", "Ines", "Tom"),
    },
  });
  ev("e-assembly", "Monthly assembly", at(7, 18, 30), at(7, 20, 30), {
    by: "Nora",
    rec: {
      location: "Common house",
      category: "governance",
      participants: ppl(
        "Nora",
        "Maya",
        "Elena",
        "Omar",
        "Priya",
        "Jonas",
        "Luca",
      ),
    },
  });
  ev("e-yoga", "Yoga in the orchard", at(2, 8), at(2, 9), {
    by: "Aiko",
    rec: {
      category: "wellbeing",
      frequency: "weekly",
      participants: ppl("Aiko", "Priya", "Elena"),
    },
  });
  ev("e-kids", "Kids' craft morning", at(6, 10), at(6, 12), {
    by: "Priya",
    rec: {
      location: "Community room",
      category: "kids",
      participants: ppl("Priya", "Sam"),
    },
  });
  ev("e-market", "Winter market stall", at(10, 9), at(10, 14), {
    by: "Omar",
    rec: {
      location: "Town square",
      category: "food",
      participants: ppl("Omar", "Aiko"),
    },
  });
  ev("e-film", 'Film night: "The Biggest Little Farm"', at(4, 20), at(4, 22), {
    by: "Sam",
    rec: {
      location: "Community room",
      participants: ppl("Sam", "Luca", "Jonas"),
    },
  });
  ev("e-solstice", "Winter solstice party", at(21, 17), at(21, 23), {
    by: "Elena",
    rec: {
      location: "Courtyard",
      category: "events",
      participants: ppl("Elena", "Aiko", "Sam", "Priya", "Maya"),
    },
  });
  ev("e-bake", "Bread baking circle", at(-2, 15), at(-2, 17), {
    by: "Ines",
    rec: {
      location: "Kitchen",
      participants: ppl("Ines", "Elena"),
      status: "completed",
    },
  });
  ev("e-swap", "Clothes swap", at(13, 14), at(13, 17), {
    by: "Nora",
    rec: { location: "Common house", participants: ppl("Nora", "Priya") },
  });
  ev("e-beekeep", "Beekeeping check", at(9, 11), at(9, 12), {
    by: "Aiko",
    rec: { location: "Orchard", participants: ppl("Aiko") },
  });

  // ── Library of things ──────────────────────────────────────────────────
  const thing = (id, type, o = {}) =>
    put(HUB, "library", {
      id,
      type,
      borrowed: false,
      borrower: null,
      category: o.category ?? "Uncategorized",
      description: o.description ?? "",
      value: 0,
      created: ago(30),
      createdBy: P[o.by ?? "Tom"].id,
      bookings: o.bookings ?? [],
    });
  const booking = (who, from, to) => ({
    id: `b-${who}-${from}`,
    start: dayOff(from),
    end: dayOff(to),
    borrowerId: P[who].id,
    borrower: `${P[who].first_name} ${P[who].last_name[0]}.`,
    created: ago(2),
  });
  thing("Cordless drill", "tool", {
    category: "Tools",
    value: 120,
    bookings: [booking("Luca", -1, 2)],
  });
  thing("Pressure washer", "tool", { category: "Tools", value: 180 });
  thing("Ladder (3 m)", "tool", { category: "Tools", value: 90 });
  thing("Sewing machine", "equipment", {
    category: "Craft",
    value: 150,
    bookings: [booking("Priya", 0, 4)],
  });
  thing("Projector", "equipment", {
    category: "Media",
    value: 300,
    bookings: [booking("Sam", 4, 4)],
  });
  thing("Camping tent (4 p)", "equipment", {
    category: "Outdoors",
    value: 160,
  });
  thing("Cargo bike", "equipment", {
    category: "Mobility",
    value: 2200,
    bookings: [booking("Aiko", -3, -1)],
  });
  thing("Bread maker", "equipment", { category: "Kitchen", value: 70 });
  thing("Gaia's Garden", "book", { category: "Books", value: 25 });
  thing("Mushroom grow kit", "other", { category: "Garden", value: 30 });
  thing("Guest room", "accommodation", {
    category: "Rooms",
    value: 0,
    bookings: [booking("Jonas", 6, 8)],
  });
  thing("Jam funnel set", "equipment", { category: "Kitchen", value: 12 });

  // ── Roles ──────────────────────────────────────────────────────────────
  const role = (id, title, description, who) =>
    put(HUB, "roles", {
      id,
      title,
      description,
      participants: ppl(...who),
      created: ago(40),
    });
  role(
    "r-garden",
    "Garden steward",
    "Keeps the beds, the compost and the watering rota alive.",
    ["Kofi", "Nora"],
  );
  role(
    "r-treasurer",
    "Treasurer",
    "Keeps the shared pot honest and posts the monthly flows.",
    ["Omar"],
  );
  role(
    "r-welcome",
    "Welcome host",
    "Greets newcomers and walks them through the hub.",
    ["Maya", "Elena"],
  );
  role(
    "r-tools",
    "Tool librarian",
    "Checks things in and out, and fixes what comes back broken.",
    ["Tom", "Luca"],
  );
  role(
    "r-kitchen",
    "Kitchen coordinator",
    "Plans the shared meals and the pantry.",
    ["Ines", "Aiko", "Priya"],
  );
  role(
    "r-facil",
    "Facilitator",
    "Holds the assembly and keeps decisions moving.",
    ["Nora", "Jonas"],
  );

  // ── Lists ──────────────────────────────────────────────────────────────
  put(HUB, "checklists", {
    id: "shopping",
    type: "shopping",
    created: ago(5),
    creator: P.Ines.id,
    items: [
      { text: "Oat milk ×6", checked: true },
      { text: "Lentils 5 kg", checked: false },
      { text: "Lamp oil", checked: false },
      { text: "Seed potatoes", checked: false },
      { text: "Coffee beans", checked: true },
      { text: "Bin bags", checked: false },
    ],
  });
  put(HUB, "checklists", {
    id: "agenda",
    type: "agenda",
    created: ago(5),
    creator: P.Nora.id,
    items: [
      { text: "Solstice party budget", checked: false },
      { text: "New member: welcome Omar", checked: true },
      { text: "Greenhouse repair", checked: false },
    ],
  });
  put(HUB, "checklists", {
    id: "solstice-prep",
    title: "Solstice prep",
    type: "checklist",
    created: ago(2),
    creator: P.Elena.id,
    items: [
      { text: "Book the courtyard", checked: true },
      { text: "Lanterns", checked: true },
      { text: "Soup for 40", checked: false },
      { text: "Music", checked: false },
      { text: "Fire safety kit", checked: false },
    ],
  });

  // ── Money and time: shared expenses → Flows & Balances ─────────────────
  const exp = (id, desc, amount, paidBy, split, days, currency = "eur") =>
    put(HUB, "expenses", {
      id,
      description: desc,
      amount,
      currency,
      paidBy: P[paidBy].id,
      splitWith: split.map((n) => P[n].id),
      created: ago(days),
    });
  exp(
    "x1",
    "Seeds and compost",
    64,
    "Kofi",
    ["Kofi", "Nora", "Ines", "Tom"],
    9,
  );
  exp(
    "x2",
    "Community dinner groceries",
    118,
    "Elena",
    ["Elena", "Maya", "Luca", "Aiko", "Sam", "Priya"],
    6,
  );
  exp("x3", "Greenhouse hinges", 38, "Tom", ["Tom", "Kofi"], 3);
  exp("x4", "Paint and brushes", 92, "Priya", ["Priya", "Aiko", "Omar"], 11);
  exp("x5", "Wifi repeater", 45, "Jonas", ["Jonas", "Aiko", "Sam", "Luca"], 2);
  exp(
    "x6",
    "Lanterns for the solstice",
    56,
    "Sam",
    ["Sam", "Elena", "Aiko"],
    1,
  );
  exp("x7", "Bike brake pads", 24, "Luca", ["Luca", "Sam"], 4);
  exp("x8", "Fixing the greenhouse", 3, "Tom", [], 3, "hour");
  exp("x9", "Cooking for the dinner", 4, "Elena", [], 6, "hour");
  exp("x10", "Compost turning", 2, "Kofi", [], 4, "hour");

  // ── Stock: the pantry and the workshop shelf ───────────────────────────
  const spec = (name, category, unit, target, min) => {
    const s = inv.createStockItemSpec({
      name,
      category,
      unit,
      target,
      min,
      createdBy: P.Ines.id,
    });
    put(HUB, "stock", s);
    return s.id;
  };
  const stockEv = (itemId, kind, quantity, unit, who, daysAgo) => {
    const e = inv.buildStockEvent({
      holonId: HUB,
      kind,
      itemId,
      quantity,
      unit,
      actor: { id: P[who].id, first_name: who },
      now: Date.now() - daysAgo * DAY,
    });
    put(HUB, "rea_events", e);
  };
  const shelf = [
    ["Rice", "pantry", "kg", 20, 5, 14, 3],
    ["Lentils", "pantry", "kg", 10, 3, 2, 0],
    ["Olive oil", "pantry", "l", 12, 4, 7, 1],
    ["Oat milk", "pantry", "l", 18, 6, 4, 0],
    ["Coffee", "pantry", "kg", 4, 1, 2.5, 0],
    ["Honey", "pantry", "jar", 24, 6, 31, 0],
    ["Firewood", "house", "crate", 10, 4, 3, 0],
    ["Lamp oil", "house", "l", 6, 2, 0, 0],
    ["Screws (assorted)", "workshop", "box", 6, 2, 5, 0],
    ["Seed potatoes", "garden", "kg", 15, 5, 12, 0],
  ];
  for (const [name, cat, unit, target, min, have, used] of shelf) {
    const id = spec(name, cat, unit, target, min);
    if (have + used > 0)
      stockEv(id, "stock:produced", have + used, unit, "Ines", 10);
    if (used > 0) stockEv(id, "stock:consumed", used, unit, "Aiko", 2);
  }

  // ── Needs & offers ─────────────────────────────────────────────────────
  const need = (id, title, who, qty, unit, category, desc, daysAgo) =>
    put(
      HUB,
      "quests",
      needs.createNeed({
        id,
        holonId: HUB,
        initiator: P[who],
        title,
        description: desc,
        demand: { quantity: qty, unit },
        category,
        now: Date.now() - daysAgo * DAY,
      }),
    );
  const offer = (
    h,
    id,
    title,
    who,
    qty,
    unit,
    category,
    desc,
    daysAgo,
    mode = "give",
  ) =>
    put(
      h,
      "quests",
      offers.createOffer({
        id,
        holonId: h,
        initiator: P[who],
        title,
        description: desc,
        supply: { quantity: qty, unit },
        category,
        mode,
        now: Date.now() - daysAgo * DAY,
      }),
    );
  need(
    "n-lentils",
    "Lentils for the community kitchen",
    "Ines",
    8,
    "kg",
    "food",
    "We are down to the last two kilos.",
    1,
  );
  need(
    "n-lift",
    "A ride to the seed swap",
    "Nora",
    2,
    "seat",
    "mobility",
    "Saturday morning, back by lunch.",
    2,
  );
  need(
    "n-hands",
    "Two hands to move the woodpile",
    "Tom",
    3,
    "hour",
    "labour",
    "Before the rain on Thursday.",
    0,
  );
  need(
    "n-jars",
    "Clean glass jars",
    "Aiko",
    30,
    "one",
    "kitchen",
    "For honey and jam.",
    3,
  );
  offer(
    HUB,
    "o-honey",
    "Wildflower honey",
    "Aiko",
    12,
    "jar",
    "food",
    "From our own hives, this autumn.",
    2,
  );
  offer(
    HUB,
    "o-bread",
    "Sourdough loaves on Fridays",
    "Ines",
    6,
    "loaf",
    "food",
    "Baked in the common oven.",
    4,
  );
  offer(
    HUB,
    "o-bike",
    "Bike repair lessons",
    "Luca",
    4,
    "hour",
    "skills",
    "Bring your bike, leave knowing how to fix it.",
    1,
  );
  offer(
    HUB,
    "o-seedlings",
    "Kale and chard seedlings",
    "Kofi",
    40,
    "one",
    "garden",
    "Hardy and ready to plant.",
    5,
  );
  offer(
    PARTNER,
    "o-wood",
    "Reclaimed timber",
    "Jonas",
    2,
    "m³",
    "materials",
    "Oak and pine from the old barn.",
    3,
  );
  offer(
    PARTNER2,
    "o-lentils",
    "Organic lentils (bulk)",
    "Omar",
    25,
    "kg",
    "food",
    "Co-op surplus from the last order.",
    1,
  );

  // ── Federation: two partner hubs this one links with ───────────────────
  try {
    const fed = await import(base + "federation/index.js");
    if (typeof fed.setFederationPartner === "function") {
      const lenses = ["quests", "library", "stock"];
      for (const partner of [PARTNER, PARTNER2]) {
        await fed
          .setFederationPartner(hs, HUB, partner, {
            lenses: Object.fromEntries(lenses.map((l) => [l, "both"])),
          })
          .catch(() => {});
      }
    }
  } catch {
    /* federation chips are a nice-to-have */
  }

  await Promise.allSettled(puts);
  return puts.length;
}

export const DEMO_USER = {
  id: 900000001,
  provider: "telegram",
  first_name: "Maya",
  last_name: "Okafor",
};
