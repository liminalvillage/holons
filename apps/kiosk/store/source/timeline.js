// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The one timeline the promo (comp.html) and the App Store preview
// (preview.html) share. "Commons" (music.mjs) runs at 96 bpm: a bar is
// 2.5 s, a beat 0.625 s, and every scene is a whole number of bars, every
// caption change on a beat. Promo seconds; the preview is 5 s → 30 s.
window.BAR = 2.5;
window.SCENES = [
  { kind: "intro", dur: 5 },
  {
    clip: "T-wall",
    from: 0.5,
    speed: 1.4,
    dur: 5,
    note: "#ffe79a",
    kick: "the wall",
    beats: [
      [0, "Every task, a sticky note."],
      [2.5, "Join in. Mark it done."],
    ],
    sub: "Your hub’s to-do list, on one wall everyone can read.",
  },
  {
    clip: "C-week",
    from: 0.3,
    speed: 1,
    dur: 5,
    note: "#c2e3f0",
    kick: "the calendar",
    beats: [
      [0, "Everything that’s on."],
      [2.5, "This week. This month."],
    ],
    sub: "Dinners, workdays and assemblies in one shared calendar.",
  },
  {
    clip: "D-deck",
    from: 0.6,
    speed: 1,
    dur: 5,
    note: "#ffc7b8",
    kick: "your deck",
    beats: [
      [0, "Swipe to pick your part."],
      [2.5, "I’m in. Appreciate. Skip."],
    ],
    sub: "Everyone gets their own deck of what needs doing.",
  },
  {
    clip: "O-offers",
    from: 0.8,
    speed: 1.6,
    dur: 2.5,
    note: "#c4e8cd",
    kick: "needs & offers",
    beats: [[0, "Offer what you have."]],
    sub: "Ask and offer across linked hubs.",
    cut: true,
  },
  {
    clip: "L-library",
    from: 1,
    speed: 1.8,
    dur: 2.5,
    note: "#ddd2f1",
    kick: "library of things",
    beats: [[0, "Borrow, don’t buy."]],
    sub: "What’s in, and who has what out.",
    cut: true,
  },
  {
    clip: "S-stock",
    from: 0.9,
    speed: 1.3,
    dur: 2.5,
    note: "#e6efa7",
    kick: "the shelf",
    beats: [[0, "Know what’s on the shelf."]],
    sub: "Low items flagged to restock.",
    cut: true,
  },
  {
    clip: "B-balances",
    from: 0.8,
    speed: 1.6,
    dur: 2.5,
    note: "#ffe79a",
    kick: "balances",
    beats: [[0, "Who owes whom."]],
    sub: "Shared costs and hours as mutual credit.",
    cut: true,
  },
  { kind: "outro", dur: 5 },
];
(function () {
  let T = 0;
  for (const s of window.SCENES) {
    s.t0 = T;
    T += s.dur;
  }
  window.SONG = T;
})();
