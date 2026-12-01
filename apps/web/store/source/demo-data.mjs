// SPDX-License-Identifier: AGPL-3.0-or-later
// The fictional dataset behind every store capture: "Northwind Commons", a
// small co-operative, and its partner "Riverside Makers". Every person and
// organisation is invented; member ids are hashes of the invented names.
import crypto from "crypto";
export const hex = (s) =>
  crypto
    .createHash("sha256")
    .update("holons-store-demo:" + s)
    .digest("hex");
export const PEOPLE = [
  ["alex", "Alex", "Moreno"],
  ["priya", "Priya", "Nair"],
  ["tomas", "Tomás", "Lindqvist"],
  ["amara", "Amara", "Okafor"],
  ["jun", "Jun", "Takeda"],
  ["sofia", "Sofia", "Rinaldi"],
  ["malik", "Malik", "Haddad"],
  ["elena", "Elena", "Petrova"],
];
export function dataset(ME, today = new Date("2026-11-30T09:00:00")) {
  const id = (k) => (k === "alex" ? ME : hex(k));
  const P = Object.fromEntries(
    PEOPLE.map(([k, f, l]) => [
      k,
      { id: id(k), username: f, first_name: f, last_name: l },
    ]),
  );
  const part = (...ks) =>
    ks.map((k) => ({
      id: P[k].id,
      username: P[k].username,
      firstName: P[k].first_name,
      lastName: P[k].last_name,
    }));
  const day = (d, hh = 9, mm = 0) => {
    const x = new Date(today);
    x.setDate(x.getDate() + d);
    x.setHours(hh, mm, 0, 0);
    return x.toISOString();
  };
  const ymd = (d) => day(d).slice(0, 10);
  const created = day(-12);
  const users = PEOPLE.map(([k]) => ({
    ...P[k],
    version: "0.3",
    values: [],
    needs: [],
    participated: {},
  }));
  const init = {
    id: P.alex.id,
    username: P.alex.username,
    firstName: "Alex",
    lastName: "Moreno",
  };
  let n = 0;
  const q = (o) => ({
    id: "q" + String(++n).padStart(3, "0"),
    status: "ongoing",
    type: "task",
    participants: [],
    appreciation: [],
    created,
    initiator: init,
    ...o,
  });
  const quests = [
    q({
      title: "Prepare Q1 budget proposal",
      description: "Draft the spending plan for the general assembly.",
      participants: part("priya", "alex"),
      priority: "high",
      dueDate: ymd(3),
      category: "finance",
      orderIndex: 1,
    }),
    q({
      title: "Onboard two new members",
      description: "Welcome pack, accounts, first-week buddy.",
      participants: part("amara"),
      priority: "medium",
      dueDate: ymd(5),
      category: "people",
      orderIndex: 2,
    }),
    q({
      title: "Repair the workshop ventilation",
      participants: part("tomas", "malik"),
      priority: "urgent",
      dueDate: ymd(1),
      category: "facilities",
      orderIndex: 3,
    }),
    q({
      title: "Update supplier contracts",
      participants: part("sofia"),
      priority: "medium",
      dueDate: ymd(8),
      category: "operations",
      orderIndex: 4,
    }),
    q({
      title: "Publish the November newsletter",
      participants: part("elena", "jun"),
      priority: "low",
      dueDate: ymd(2),
      category: "comms",
      orderIndex: 5,
    }),
    q({
      title: "Inventory check: pantry and tools",
      participants: [],
      priority: "low",
      category: "operations",
      orderIndex: 6,
    }),
    q({
      title: "Plan the winter solar maintenance",
      participants: part("malik"),
      priority: "medium",
      dueDate: ymd(10),
      category: "facilities",
      orderIndex: 7,
    }),
    q({
      title: "Book venue for the spring retreat",
      participants: [],
      priority: "medium",
      category: "events",
      orderIndex: 8,
    }),
    q({
      title: "Collect member feedback survey",
      participants: part("jun"),
      priority: "low",
      category: "people",
      orderIndex: 9,
    }),
    q({
      title: "Fix the shared calendar feed",
      done: true,
      participants: part("jun"),
      appreciation: part("alex", "priya"),
      completedAt: day(-2),
      category: "tech",
      orderIndex: 10,
    }),
    q({
      title: "Annual accounts filed",
      done: true,
      participants: part("priya"),
      appreciation: part("sofia", "alex", "amara"),
      completedAt: day(-4),
      category: "finance",
      orderIndex: 11,
    }),
    q({
      title: "Deep-clean the kitchen",
      done: true,
      participants: part("amara", "elena", "tomas"),
      appreciation: part("jun"),
      completedAt: day(-1),
      category: "facilities",
      orderIndex: 12,
    }),
    q({
      title: "Garden beds put to rest for winter",
      done: true,
      participants: part("malik", "sofia"),
      appreciation: part("alex"),
      completedAt: day(-6),
      category: "facilities",
      orderIndex: 13,
    }),
    // events (calendar)
    q({
      type: "event",
      title: "Weekly coordination",
      when: day(0, 10),
      ends: day(0, 11),
      location: "Main hall",
      participants: part("alex", "priya", "amara", "jun", "sofia"),
    }),
    q({
      type: "event",
      title: "Finance circle",
      when: day(1, 14),
      ends: day(1, 15, 30),
      location: "Office",
      participants: part("priya", "sofia", "alex"),
    }),
    q({
      type: "event",
      title: "Workshop open day",
      when: day(2, 9, 30),
      ends: day(2, 12, 30),
      location: "Workshop",
      participants: part("tomas", "malik", "elena"),
    }),
    q({
      type: "event",
      title: "Community lunch",
      when: day(2, 12, 30),
      ends: day(2, 14),
      location: "Kitchen",
      participants: part("amara", "elena", "jun", "alex"),
    }),
    q({
      type: "event",
      title: "New member welcome",
      when: day(3, 17),
      ends: day(3, 18),
      participants: part("amara", "alex"),
    }),
    q({
      type: "event",
      title: "Solar panel inspection",
      when: day(4, 8),
      ends: day(4, 10),
      location: "Roof",
      participants: part("malik"),
    }),
    q({
      type: "event",
      title: "General assembly",
      when: day(4, 18),
      ends: day(4, 20),
      location: "Main hall",
      participants: part(
        "alex",
        "priya",
        "tomas",
        "amara",
        "jun",
        "sofia",
        "malik",
        "elena",
      ),
    }),
    q({
      type: "event",
      title: "Newsletter review",
      when: day(1, 10),
      ends: day(1, 11),
      participants: part("elena", "jun"),
    }),
    q({
      type: "event",
      title: "Supplier call",
      when: day(3, 11),
      ends: day(3, 11, 45),
      participants: part("sofia"),
    }),
    q({
      type: "event",
      title: "Repair café",
      when: day(5, 10),
      ends: day(5, 13),
      location: "Workshop",
      participants: part("tomas", "elena", "malik"),
    }),
  ];
  const roles = [
    [
      "Facilitator",
      "Holds the agenda and the time at every meeting.",
      ["alex"],
    ],
    [
      "Treasurer",
      "Keeps the books, prepares budgets and pays suppliers.",
      ["priya"],
    ],
    [
      "Workshop steward",
      "Keeps tools safe, sharp and booked.",
      ["tomas", "malik"],
    ],
    ["Kitchen lead", "Plans the community meals and the pantry.", ["amara"]],
    ["Comms", "Newsletter, website and social channels.", ["elena", "jun"]],
    ["Procurement", "Suppliers, orders and contracts.", ["sofia"]],
    ["Energy keeper", "Solar, heating and the energy log.", ["malik"]],
    ["Welcome buddy", "First friend of every new member.", []],
  ].map(([title, description, ks]) => ({
    id: title,
    title,
    description,
    participants: ks.map((k) => ({
      id: P[k].id,
      username: P[k].username,
      first_name: P[k].first_name,
      last_name: P[k].last_name,
    })),
    created,
  }));
  let e = 0;
  const ex = (paidBy, amount, description, splitWith = [], d = -3) => ({
    id: "e" + String(++e).padStart(3, "0"),
    created: day(d, 12),
    amount,
    currency: "eur",
    description,
    paidBy: P[paidBy].id,
    splitWith: splitWith.map((k) => P[k].id),
  });
  const expenses = [
    ex("priya", 186.4, "Groceries for the community lunch", [], -1),
    ex("tomas", 92.0, "Ventilation filters", ["tomas", "malik", "alex"], -2),
    ex("sofia", 240.0, "Cleaning supplies, bulk order", [], -3),
    ex("alex", 64.5, "Printer paper and toner", ["alex", "elena", "jun"], -4),
    ex("amara", 38.2, "Welcome pack goodies", ["amara", "alex"], -5),
    ex("malik", 120.0, "Solar inverter service", [], -6),
    ex("elena", 45.0, "Newsletter hosting", ["elena", "jun", "alex"], -8),
    ex("jun", 29.9, "Calendar sync service", [], -9),
  ];
  const li = (idk, type, category, description, value, extra = {}) => ({
    id: idk,
    type,
    borrowed: false,
    borrower: null,
    category,
    description,
    value,
    created,
    createdBy: P.tomas.id,
    createdByUsername: P.tomas.username,
    bookings: [],
    ...extra,
  });
  const bk = (k, s, en) => ({
    id: "b-" + k + s,
    start: ymd(s),
    end: ymd(en),
    borrowerId: P[k].id,
    borrower: P[k].first_name + " " + P[k].last_name,
    borrowerInitials: P[k].first_name[0] + P[k].last_name[0],
    created: day(-2),
  });
  const library = [
    li(
      "Cordless drill",
      "tool",
      "Workshop",
      "18 V, two batteries and a bit set.",
      140,
      { bookings: [bk("malik", -1, 1)] },
    ),
    li(
      "Cargo bike",
      "equipment",
      "Mobility",
      "Electric assist, 100 kg load.",
      2400,
      { bookings: [bk("amara", 0, 0), bk("jun", 3, 4)] },
    ),
    li("Projector", "equipment", "Events", "Full HD with HDMI and USB-C.", 450),
    li(
      "Sewing machine",
      "tool",
      "Workshop",
      "Heavy duty, with spare needles.",
      260,
    ),
    li("Pressure washer", "tool", "Garden", "With patio cleaner head.", 180, {
      bookings: [bk("sofia", 2, 2)],
    }),
    li("Guest room", "accommodation", "Spaces", "Double bed, sleeps two.", 0, {
      bookings: [bk("elena", 4, 6)],
    }),
    li(
      "Facilitation handbook",
      "book",
      "Books",
      "Sociocracy and consent decision-making.",
      25,
    ),
    li(
      "Camping kit",
      "equipment",
      "Outdoors",
      "Tent for four, stove and lamps.",
      320,
    ),
  ];
  const shopping = {
    id: "shopping",
    type: "shopping",
    title: "Shopping list",
    created,
    items: [
      ["Oat milk (12)", false, "Kitchen"],
      ["Coffee beans", false, "Kitchen"],
      ["Dish soap", true, "Cleaning"],
      ["Bin bags", false, "Cleaning"],
      ["AA batteries", false, "Workshop"],
      ["Sandpaper set", true, "Workshop"],
      ["Seed potatoes", false, "Garden"],
      ["Printer toner", false, "Office"],
    ].map(([text, checked, category], i) => ({
      id: "s" + (i + 1),
      text,
      checked,
      category,
      createdBy: P.amara.id,
    })),
  };
  const checklists = [
    {
      id: "Opening the workshop",
      type: "checklist",
      created,
      creator: P.tomas.id,
      items: [
        { text: "Unlock and switch on ventilation", checked: true },
        { text: "Check first-aid kit", checked: true },
        { text: "Sign the tool log", checked: false },
        { text: "Sweep the floor at close", checked: false },
      ],
    },
    {
      id: "General assembly prep",
      type: "agenda",
      created,
      creator: P.alex.id,
      items: [
        { text: "Share the agenda a week ahead", checked: true },
        { text: "Budget proposal attached", checked: false },
        { text: "Book the main hall", checked: true },
        { text: "Arrange childcare", checked: false },
        { text: "Prepare consent round", checked: false },
      ],
    },
    {
      id: "Welcome a new member",
      type: "checklist",
      created,
      creator: P.amara.id,
      items: [
        { text: "Create their account", checked: true },
        { text: "Pair with a welcome buddy", checked: false },
        { text: "Tour of the spaces", checked: false },
      ],
    },
  ];
  // The partner organisation: a few things it shares with Northwind.
  const partner = {
    quests: [
      {
        id: "r001",
        title: "Shared tool day at the maker space",
        type: "event",
        status: "ongoing",
        when: day(5, 14),
        ends: day(5, 17),
        location: "Riverside Makers",
        participants: part("tomas"),
        appreciation: [],
        created,
        initiator: init,
      },
    ],
    library: [
      li(
        "Laser cutter",
        "equipment",
        "Workshop",
        "60 W, 600 × 400 mm bed, booked by the hour.",
        5200,
      ),
    ],
  };
  return {
    P,
    users,
    quests,
    roles,
    expenses,
    library,
    shopping,
    checklists,
    partner,
  };
}
