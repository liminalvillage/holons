<script lang="ts" context="module">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  import type { LensDirections } from "$lib/dock";
  import { parseTrail, type Step } from "$lib/noosphere";

  // What the federation said, kept across visits to the view (and across
  // views): a toggle back to the noosphere repaints at once instead of
  // reading every partner again. Read fresh once per session behind it.
  const partnerMap = new Map<string, string[]>();
  const configs = new Map<string, Record<string, LensDirections>>();
  /** Names the federation records carry: the LAST read wins, and only as a fallback. */
  const snapNames = new Map<string, string>();
  const fresh = new Set<string>();
  /** Names resolved FOR each holon (the dock's own authority, resolveNames). */
  const authNames = new Map<string, string>();
  const asked = new Set<string>();
  /** Ids the resolver has answered for (named or not), or gave up waiting on. */
  const answered = new Set<string>();
  /**
   * Each frame's circle order, frozen the first time its own record is read:
   * a flower never reshuffles under the person as flows arrive, and a
   * preview lands exactly as it was seen.
   */
  const ranks = new Map<string, string[]>();
  /** The top level's order, first seen first: hubs arriving late join at the end. */
  const rootOrder: string[] = [];

  /** The trail the person last stood on: a toggle back (or a reload) lands there. */
  const TRAIL_KEY = "kiosk_noo_trail";
  function readTrail(): Step[] {
    try {
      return parseTrail(JSON.parse(sessionStorage.getItem(TRAIL_KEY) ?? "[]"));
    } catch {
      return [];
    }
  }
  const kept = { trail: null as Step[] | null };
  /**
   * The resolver's lookup as last heard — outside the component's reactivity
   * on purpose: the scene re-reads it with its own coalesced tick.
   */
  const heard = { nameOf: (id: string) => id };
</script>

<script lang="ts">
  // The noosphere: federation as circles within circles. The frame is one
  // holon — its orb at the centre, its federation partners the orbs round
  // it, ring by ring on the hexagonal lattice (lib/noosphere flowerOf). A
  // line joins two holons federated with each other: solid when something
  // flows, an arrowhead at whichever end it flows to; dotted when nothing
  // does yet. Every holon wears what its orb wears in the Holosphere — its
  // colour, its mark, its name — and the list beside the scene is the
  // dock's own drawer card. A tap falls into a circle: what is inside it
  // comes up as the camera closes in, laid out by the very call that lays
  // it out once entered, so the landing changes nothing. A double tap (or a
  // held press) opens the holon's board instead.
  //
  // The scene is drawn once in the frame's unit circle and the camera is the
  // SVG viewBox, so a flight writes one attribute per frame. Names are NOT
  // in that scene: they are set in real pixels on a layer of their own,
  // fitted to each circle once the stage is measured — a font size in the
  // camera's tiny units was laid out by some engines at the first, unmeasured
  // scale and only corrected by a zoom.
  import { onDestroy, onMount, tick } from "svelte";
  import { get } from "svelte/store";
  import { isValidCell } from "h3-js";
  import { getFederationSnapshot } from "@holons/core/federation";
  import { shortId } from "@holons/core/identity";
  import { getHolosphere } from "$lib/holosphere";
  import { readCache } from "$lib/dockcache";
  import { IDENTICON_SIZE, identiconCells } from "$lib/identicon";
  import { holonColor, holonColors, inkOn } from "$lib/palette";
  import {
    invalidateName,
    isPrimedName,
    nameOf,
    resolveNames,
  } from "$lib/names";
  import { fedLensLabel } from "$lib/fedrequests";
  import {
    dockEntries,
    matchesText,
    pairFlows,
    rememberBoard,
  } from "$lib/dock";
  import {
    FRAME,
    HOLD_MS,
    HOME,
    LENS_TABS,
    MAX_CHILDREN,
    ROOT,
    ROOT_ROT,
    channel,
    childRot,
    childrenOf,
    easeInOut,
    fitLabel,
    flowerOf,
    idTail,
    lerpCam,
    orderKids,
    placeCard,
    streamOf,
    tapMeaning,
    ties,
    travel,
    twins,
    wheelGate,
    type Cam,
    type Fit,
    type Flower,
    type Measure,
    type Rect,
    type Seg,
    type Slot,
    type Stream,
    type WheelState,
    markPlace,
    MARK_BOX_H,
    MARK_BOX_W,
    MARK_DROP,
  } from "$lib/noosphere";
  import { t, type MessageKey } from "$lib/i18n";
  import Icon from "./Icon.svelte";
  import Identicon from "./Identicon.svelte";

  /** The hubs at the top of the noosphere — the dock's. */
  export let hubs: readonly { id: string; name: string }[] = [];
  /** The search box: dims the circles whose name doesn't answer it. */
  export let query = "";
  export let onopen: (hub: string) => void;
  /**
   * Open the flow editor for the pair (DockView owns the Modal and the
   * FederationLens in it — the one place a flow is written).
   */
  export let ontend:
    | ((
        holon: string,
        partner: string,
        holonName: string,
        partnerName: string,
      ) => void)
    | undefined = undefined;
  /** A dialog over the view (the flow editor): everything holds still. */
  export let paused = false;

  const reducedMotion =
    typeof matchMedia !== "undefined" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ── The federation, read as it is needed ────────────────────────────────

  for (const [id, f] of Object.entries(
    readCache<
      Record<
        string,
        { partners?: string[]; lenses?: Record<string, LensDirections> }
      >
    >("federation", {}),
  )) {
    if (!partnerMap.has(id) && Array.isArray(f?.partners))
      partnerMap.set(id, f.partners);
    if (!configs.has(id) && f?.lenses && typeof f.lenses === "object")
      configs.set(id, f.lenses);
  }

  /** Bumped whenever a read lands: the scene re-derives. */
  let fedTick = 0;
  /**
   * Reads and names land in bursts (25 hubs, each with its partners): they
   * are gathered into one scene update every ~100 ms, never one per answer.
   */
  let bumpFed = false;
  let bumpName = false;
  let bumpTimer: ReturnType<typeof setTimeout> | null = null;
  function bump(kind: "fed" | "name") {
    if (kind === "fed") bumpFed = true;
    else bumpName = true;
    if (bumpTimer) return;
    bumpTimer = setTimeout(() => {
      bumpTimer = null;
      if (bumpFed) fedTick += 1;
      if (bumpName) nameTick += 1;
      bumpFed = bumpName = false;
    }, 100);
  }
  let reading = 0;
  const inflight = new Set<string>();

  async function load(ids: readonly string[]) {
    const want = ids.filter((id) => id && !fresh.has(id) && !inflight.has(id));
    if (!want.length) return;
    for (const id of want) inflight.add(id);
    reading += 1;
    try {
      const hs = await getHolosphere();
      await Promise.all(
        want.map(async (id) => {
          try {
            const snap = await getFederationSnapshot(hs, id);
            partnerMap.set(id, snap.federated);
            configs.set(id, snap.lensConfig);
            for (const [pid, n] of Object.entries(snap.partnerNames ?? {}))
              if (n) snapNames.set(pid, n);
            fresh.add(id);
          } catch {
            if (!partnerMap.has(id)) partnerMap.set(id, []);
          } finally {
            inflight.delete(id);
          }
        }),
      );
    } catch {
      for (const id of want) inflight.delete(id);
    } finally {
      reading -= 1;
      bump("fed");
    }
  }

  // ── Where we are ────────────────────────────────────────────────────────

  /** The frames entered, outermost first, each with its turn; empty at the top. */
  let trail: Step[] = kept.trail ?? (kept.trail = readTrail());
  $: {
    kept.trail = trail;
    try {
      sessionStorage.setItem(TRAIL_KEY, JSON.stringify(trail));
    } catch {
      /* private mode: the trail lives for this visit only */
    }
  }
  $: focus = trail.length ? trail[trail.length - 1].id : null;
  /** The frame `focus` was entered from (null: from the top). */
  $: container = trail.length > 1 ? trail[trail.length - 2].id : null;
  $: frameRot = trail.length ? trail[trail.length - 1].rot : ROOT_ROT;

  /** The dock's hubs in the order first seen: late arrivals never reshuffle it. */
  function stableRoot(list: readonly { id: string }[]): string[] {
    const now = [...new Set(list.map((h) => h.id).filter(Boolean))];
    const have = new Set(now);
    const keep = rootOrder.filter((id) => have.has(id));
    const seen = new Set(keep);
    for (const id of now) if (!seen.has(id)) keep.push(id);
    rootOrder.splice(0, rootOrder.length, ...keep);
    return keep.slice(0, MAX_CHILDREN);
  }
  $: rootIds = stableRoot(hubs);

  const flowOf = (frame: string, kid: string) => streamOf(frame, kid, configs);
  const flowWeight = (frame: string, kid: string) => {
    const s = flowOf(frame, kid);
    return 2 * s.inbound.length + s.outbound.length;
  };

  /**
   * The circles inside `id` entered from `from`, in slot order: the way back
   * first, then by what flows — ranked once the frame's own record is read,
   * then frozen. The top level keeps the dock's order, never ranked.
   */
  function orderedKids(id: string | null, from: string | null): string[] {
    if (id === null) return rootIds;
    const kids = childrenOf(id, partnerMap.get(id), from);
    const key = `${id}|${from ?? ""}`;
    let order = ranks.get(key);
    if (!order && fresh.has(id)) {
      order = orderKids(kids, from, (k) => flowWeight(id, k));
      ranks.set(key, order);
    }
    const frozen = order;
    return orderKids(
      kids,
      from,
      frozen
        ? (k) => {
            const i = frozen.indexOf(k);
            return i < 0 ? -1e6 : -i;
          }
        : (k) => flowWeight(id, k),
    );
  }
  /** The flower of `id` entered from `from` at turn `rot` — previews and frames alike. */
  function flowerFor(
    id: string | null,
    from: string | null,
    rot: number,
  ): Flower {
    return flowerOf(orderedKids(id, from), rot, id === null ? ROOT : FRAME);
  }

  $: flower =
    (void fedTick, void rootIds, flowerFor(focus, container, frameRot));
  $: kids = flower.blooms.map((b) => b.id);
  $: void load(focus ? [focus, ...kids] : kids);
  /** Each circle's preview: that partner's own flower, as entered from here. */
  $: minis =
    (void fedTick,
    new Map(
      flower.blooms.map((b) => [b.id, flowerFor(b.id, focus, childRot(b))]),
    ));
  $: seed = { x: 0, y: 0, r: flower.hub };

  onMount(() => {
    const onFedChanged = () => {
      const ids = focus ? [focus, ...kids] : kids;
      for (const id of ids) fresh.delete(id);
      void load(ids);
    };
    window.addEventListener("kiosk:federation-changed", onFedChanged);
    return () =>
      window.removeEventListener("kiosk:federation-changed", onFedChanged);
  });

  // ── Size ────────────────────────────────────────────────────────────────

  let paneW = 0;
  let paneH = 0;
  /** Nothing is drawn until the stage is measured: the first frame is the settled one. */
  $: measured = paneW > 0 && paneH > 0;
  /** The drawer's own breakpoint (HolonDrawer): under it the card is a sheet along the foot. */
  const PHONE = "(max-width: 40rem)";
  let phone = typeof matchMedia !== "undefined" && matchMedia(PHONE).matches;
  onMount(() => {
    const mq = matchMedia(PHONE);
    const on = () => (phone = mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  });
  /**
   * The width the docked card keeps on the right — the stylesheet's own
   * measure (.gutter), nothing on a phone. The scene spans the whole view;
   * the flower is centred in what the card leaves free.
   */
  let reserve = 0;
  $: stageW = Math.max(1, paneW);
  $: stageH = Math.max(1, paneH);
  $: freeW = Math.max(1, paneW - reserve);
  /**
   * Room for the trail above the flower (.gutter's height: the stylesheet
   * knows where the trail ends), and on a phone for the closed card under it.
   */
  let TOP = 56;
  $: BOTTOM = phone ? 60 : 12;
  /** Screen px per frame unit at rest. */
  $: S = Math.max(
    60,
    Math.min(freeW / 2 - (phone ? 8 : 24), (stageH - TOP - BOTTOM) / 2 - 4),
  );
  $: cx = freeW / 2;
  $: cy = TOP + (stageH - TOP - BOTTOM) / 2;

  // ── The camera ──────────────────────────────────────────────────────────

  let cam: Cam = HOME;
  $: u = cam.r / S;
  $: viewBox = `${cam.x - cx * u} ${cam.y - cy * u} ${stageW * u} ${stageH * u}`;

  // ── Names, colours, lenses ──────────────────────────────────────────────

  // Names come from the one resolver, asked FOR each holon (resolveNames —
  // what names the dock's circles too). A stored label (a dock entry, a
  // federation record's word for its partner) only stands in, muted, until
  // the resolver answers.
  let nameTick = 0;
  /**
   * The resolver's own lookup, refreshed with the scene (bump), not on every
   * answer it hears for any surface.
   */
  heard.nameOf = get(nameOf);
  const resolvedFn = (id: string) => heard.nameOf(id);
  onMount(() =>
    nameOf.subscribe((f) => {
      heard.nameOf = f;
      bump("name");
    }),
  );
  /**
   * Past this, an unanswered id shows its stored label (muted) rather than
   * waiting: at the top its mark already says which hub it is, and a blank
   * circle for longer reads as broken.
   */
  const NAME_WAIT = 3500;
  /** Re-asks for ids no source answered (a relay read that timed out). */
  const RETRY = [4000, 15000];
  async function learnNames(ids: readonly string[], attempt = 0) {
    const want = ids.filter((id) => id && (attempt > 0 || !asked.has(id)));
    if (!want.length) return;
    for (const id of want) asked.add(id);
    const late = setTimeout(() => {
      for (const id of want) answered.add(id);
      bump("name");
    }, NAME_WAIT);
    const missed: string[] = [];
    try {
      const m = await resolveNames(want);
      for (const id of want) {
        const n = m.get(id) ?? "";
        // A name only primed (another holon's label for it) is not an answer.
        if (n && n !== shortId(id) && !isPrimedName(id)) authNames.set(id, n);
        else if (!authNames.has(id)) missed.push(id);
      }
    } catch {
      missed.push(...want);
    } finally {
      clearTimeout(late);
      // The resolver has had its say: an id it could not name shows its
      // stored label now (a retry may still name it later).
      for (const id of want) answered.add(id);
      bump("name");
    }
    if (missed.length && attempt < RETRY.length && alive)
      retries.push(
        setTimeout(() => {
          for (const id of missed) invalidateName(id);
          void learnNames(missed, attempt + 1);
        }, RETRY[attempt]),
      );
  }
  let alive = true;
  const retries: ReturnType<typeof setTimeout>[] = [];
  $: void learnNames([...trail.map((s) => s.id), ...kids]);
  // The previews' circles too, so a flight in lands on names already asked.
  $: void learnNames(
    [...minis.values()].flatMap((m) => m.blooms.map((b) => b.id)),
  );

  /** The name a source answered for `id` (never a primed or stored label), or "". */
  function sureName(id: string): string {
    const auth = authNames.get(id);
    if (auth) return auth;
    const r = resolvedFn(id);
    return r && r !== shortId(id) && !isPrimedName(id) ? r : "";
  }
  /** The resolver has not answered for `id` yet: its name is a stand-in. */
  const unnamed = (id: string) => !sureName(id) && !answered.has(id);
  function label(id: string, resolved: (id: string) => string): string {
    const sure = sureName(id);
    if (sure) return sure;
    const r = resolved(id);
    return (
      $dockEntries.find((e) => e.id === id)?.name ||
      hubs.find((h) => h.id === id)?.name ||
      snapNames.get(id) ||
      r ||
      shortId(id) ||
      id
    );
  }
  $: nm =
    (void fedTick,
    void nameTick,
    void hubs,
    void $dockEntries,
    (id: string) => label(id, resolvedFn));
  $: naming = (void nameTick, unnamed);
  /**
   * Circles whose names read alike, among names a source has answered for
   * (a stand-in is no one's twin): they carry their id tail, on the circle
   * and in the panel alike.
   */
  $: twinSet =
    (void nameTick,
    twins(
      kids.filter((id) => !!sureName(id)),
      nm,
    ));
  /** A circle's name as the panel and the card print it ("…" while asked for). */
  $: shown = (id: string) =>
    naming(id) ? "…" : twinSet.has(id) ? `${nm(id)} ${idTail(id)}` : nm(id);
  $: lensName = (lens: string) =>
    LENS_TABS[lens]
      ? $t(LENS_TABS[lens] as MessageKey)
      : fedLensLabel($t, lens);
  /** Lens labels, each once (offers and needs share a tab). */
  $: lensList = (lenses: readonly string[]) => [
    ...new Set(lenses.map((l) => lensName(l))),
  ];
  const isCell = (id: string) => {
    try {
      return isValidCell(id);
    } catch {
      return false;
    }
  };
  $: colorOf = (id: string | null) =>
    id ? holonColor(id, $holonColors) : "var(--teal)";
  /**
   * `--on-c` for a caretaker's literal colour, which the palette's ink was
   * never tuned against (the note palette reads with the theme's ink).
   */
  $: inkStyle = (id: string) => {
    const ink = inkOn(colorOf(id));
    return ink ? ` --on-c: ${ink};` : "";
  };

  // ── The scene, in frame units ───────────────────────────────────────────

  $: slotOf = new Map(flower.blooms.map((b) => [b.id, b]));

  $: frameStreams =
    (void fedTick,
    new Map<string, Stream>(
      focus ? flower.blooms.map((b) => [b.id, flowOf(focus, b.id)]) : [],
    ));

  /**
   * A current between two holons federated with each other — one grammar
   * for the frame's own channels and for its partners' ties to each other.
   * Its bed runs from one to the other in their two colours; on it, what
   * flows each way travels as beads in the colour of the holon it leaves.
   */
  type Link = {
    key: string;
    /** The frame's holon on a channel; one of two partners on a tie. */
    a: string;
    b: string;
    tie: boolean;
    /** The bed, centre to centre: the orbs, drawn over it, hide what runs under them. */
    d: string;
    /** Rim to rim: where the bed's colour runs from `a`'s to `b`'s. */
    span: Seg;
    /** What flows to `b` (it leaves `a`): the beads' path and the arrowhead they end on. */
    toB: string;
    headB: string;
    /** And what flows to `a`. */
    toA: string;
    headA: string;
    /** Federated, nothing flowing yet. */
    quiet: boolean;
  };
  const segD = (s: Seg) => `M${s.x0} ${s.y0}L${s.x1} ${s.y1}`;
  /** A filled arrowhead at one end of `s` (0: its start, 1: its end), pointing at it. */
  function head(s: Seg, end: 0 | 1, size: number): string {
    const L = Math.hypot(s.x1 - s.x0, s.y1 - s.y0) || 1;
    const k = end ? 1 : -1;
    const ux = (k * (s.x1 - s.x0)) / L;
    const uy = (k * (s.y1 - s.y0)) / L;
    const tx = end ? s.x1 : s.x0;
    const ty = end ? s.y1 : s.y0;
    const bx = tx - ux * size * 1.6;
    const by = ty - uy * size * 1.6;
    const w = size * 0.85;
    const f = (v: number) => +v.toFixed(5);
    return (
      `M${f(tx)} ${f(ty)}L${f(bx - uy * w)} ${f(by + ux * w)}` +
      `L${f(bx + uy * w)} ${f(by - ux * w)}Z`
    );
  }
  function linksOf(
    fl: Flower,
    focus: string | null,
    streams: ReadonlyMap<string, Stream>,
    S: number,
  ): Link[] {
    const gap = 3 / S;
    const size = 4.5 / S;
    const make = (
      key: string,
      a: string,
      A: Slot,
      b: string,
      B: Slot,
      ab: number,
      ba: number,
      tie: boolean,
    ): Link => {
      // Rim to rim, a little short of each: where the beads run.
      const A1 = { ...A, r: A.r + gap };
      const B1 = { ...B, r: B.r + gap };
      const span = channel(A1, B1, 0).mid;
      const along =
        (span.x1 - span.x0) * (B.x - A.x) + (span.y1 - span.y0) * (B.y - A.y);
      const len = Math.hypot(span.x1 - span.x0, span.y1 - span.y0);
      // Circles almost touching leave no room for beads nor an arrowhead:
      // the neck of bed between them still says they are joined.
      const open = along > 0 && len > size;
      const room = open && len > size * 3.2;
      // Flowing both ways, the two streams pass side by side.
      const ch = channel(A1, B1, ab && ba ? 3.2 / S : 0);
      return {
        key,
        a,
        b,
        tie,
        d: `M${A.x} ${A.y}L${B.x} ${B.y}`,
        span,
        toB: ab && open ? segD(ch.out) : "",
        headB: ab && room ? head(ch.out, 1, size) : "",
        toA: ba && open ? segD(ch.inn) : "",
        headA: ba && room ? head(ch.inn, 1, size) : "",
        quiet: !ab && !ba,
      };
    };
    const at = new Map(fl.blooms.map((b) => [b.id, b]));
    const out: Link[] = [];
    for (const [a, b] of ties(
      fl.blooms.map((q) => q.id),
      (id) => partnerMap.get(id),
    )) {
      const f = pairFlows(a, b, configs);
      out.push(
        make(
          `${a}|${b}`,
          a,
          at.get(a)!,
          b,
          at.get(b)!,
          f.ab.length,
          f.ba.length,
          true,
        ),
      );
    }
    if (focus) {
      const seed = { x: 0, y: 0, r: fl.hub };
      for (const b of fl.blooms) {
        const s = streams.get(b.id);
        out.push(
          make(
            `:${b.id}`,
            focus,
            seed,
            b.id,
            b,
            s?.outbound.length ?? 0,
            s?.inbound.length ?? 0,
            false,
          ),
        );
      }
    }
    return out;
  }
  $: links = (void fedTick, linksOf(flower, focus, frameStreams, S));
  /**
   * With a circle under the pointer, it and the circles it is joined to
   * stay lit; the others step back (`far`).
   */
  $: near = hot
    ? new Set([
        hot,
        ...links.flatMap((l) =>
          !l.tie ? [] : l.a === hot ? [l.b] : l.b === hot ? [l.a] : [],
        ),
      ])
    : null;

  // ── Search ──────────────────────────────────────────────────────────────

  $: filtering = query.trim() !== "";
  /** Circles whose OWN name doesn't answer the search; their channels dim too. */
  $: dimmed = new Set(
    filtering ? kids.filter((id) => !matchesText(nm(id), query)) : [],
  );

  // ── Names on the stage, in pixels ───────────────────────────────────────

  /** Width at 1px of a text in the label face, measured once the face is known. */
  let measure: Measure | null = null;
  let stageEl: HTMLDivElement;
  let rootEl: HTMLDivElement;
  onMount(() => {
    // The interface's own face: a name here is set like one anywhere else.
    const face = getComputedStyle(rootEl).fontFamily || "sans-serif";
    const ctx = document.createElement("canvas").getContext("2d");
    const make = (): Measure => {
      if (!ctx) return (s) => s.length * 0.62;
      const cache = new Map<string, number>();
      return (s) => {
        let w = cache.get(s);
        if (w === undefined) {
          ctx.font = `700 100px ${face}`;
          w = ctx.measureText(s).width / 100;
          cache.set(s, w);
        }
        return w;
      };
    };
    measure = make();
    // A face that arrives late re-measures every name.
    const again = () => (measure = make());
    void document.fonts?.ready.then(again);
    document.fonts?.addEventListener?.("loadingdone", again);
    return () => document.fonts?.removeEventListener?.("loadingdone", again);
  });

  type Label = {
    id: string;
    hub: boolean;
    x: number;
    y: number;
    fit: Fit;
    h: number;
    w: number;
    pending: boolean;
  };
  const LEAD = 1.15;

  /**
   * Every name fitted under its circle's mark at this stage size: the
   * largest size at which the whole name fits in two lines, smaller before
   * cut, cut (keeping a closing number) only at the floor. A circle too
   * small to name wears its mark alone, and a name that would run into
   * another is left to the card and the list. Pure in its arguments: the
   * first frame drawn is the settled one.
   */
  function layoutLabels(
    fl: Flower,
    S: number,
    cx: number,
    cy: number,
    measure: Measure | null,
    nm: (id: string) => string,
    naming: (id: string) => boolean,
    focus: string | null,
    phone: boolean,
    same: Set<string>,
  ): Label[] {
    if (!measure) return [];
    const min = 9;
    const set = (
      id: string,
      hub: boolean,
      s: Slot,
      tail = "",
    ): Label | null => {
      const R = s.r * S;
      if (!markPlace(R).named) return null;
      const fit = fitLabel(
        nm(id),
        { w: R * MARK_BOX_W, h: R * MARK_BOX_H },
        {
          max: Math.max(10, Math.min(R * 0.34, phone ? 14 : 16)),
          min,
          wordMin: min,
          lines: 2,
          measure,
          tail: tail || undefined,
        },
      );
      if (!fit) return null;
      return {
        id,
        hub,
        x: cx + s.x * S,
        y: cy + (s.y + s.r * MARK_DROP) * S,
        fit,
        h: fit.lines.length * fit.px * LEAD,
        w: Math.max(...fit.lines.map((l) => measure(l) * fit.px)),
        pending: naming(id),
      };
    };
    const out: Label[] = [];
    // The frame's own name first: it wins any crowding.
    const hubLabel = focus ? set(focus, true, { x: 0, y: 0, r: fl.hub }) : null;
    if (hubLabel) out.push(hubLabel);
    // Siblings that read the same carry their id tail (`same`: names a
    // source answered for only). A circle whose name is still being asked
    // for shows none: a stored label may be stale, and a name that changes
    // under the finger reads worse than one that arrives.
    const firstTry = fl.blooms
      .filter((b) => !naming(b.id))
      .map((b) => ({
        b,
        l: set(b.id, false, b, same.has(b.id) ? idTail(b.id) : ""),
      }));
    // A cut can make two names read alike: those carry the tail too.
    const shown = (l: Label | null) => (l ? l.fit.lines.join(" ") : "");
    const cutTwins = twins(
      firstTry.filter((f) => f.l?.fit.cut).map((f) => f.b.id),
      (id) => shown(firstTry.find((f) => f.b.id === id)?.l ?? null),
    );
    for (const f of firstTry) {
      let l = f.l;
      if (l && cutTwins.has(f.b.id))
        l = set(f.b.id, false, f.b, idTail(f.b.id)) ?? l;
      if (l) out.push(l);
    }
    // Names never sit on each other: a later one that would is left to the
    // card and the list.
    const placed: Rect[] = [];
    const pad = 2;
    return out.filter((l) => {
      const r = {
        x0: l.x - l.w / 2 - pad,
        x1: l.x + l.w / 2 + pad,
        y0: l.y - l.h / 2 - pad,
        y1: l.y + l.h / 2 + pad,
      };
      if (
        placed.some(
          (p) => r.x0 < p.x1 && p.x0 < r.x1 && r.y0 < p.y1 && p.y0 < r.y1,
        )
      )
        return false;
      placed.push(r);
      return true;
    });
  }

  $: labels = layoutLabels(
    flower,
    S,
    cx,
    cy,
    measure,
    nm,
    naming,
    focus,
    phone,
    twinSet,
  );
  /** First line's baseline, from the block's centre: a cap height under its top. */
  const top0 = (l: Label) => l.y - l.h / 2 + l.fit.px * 0.86;

  // ── Hover, focus, the card ──────────────────────────────────────────────

  /** The circle under the pointer or the keyboard: the rest of the flower fades. */
  let hot: string | null = null;
  let tipFor: { kind: "bloom" | "chan"; id: string } | null = null;
  let tipW = 0;
  let tipH = 0;
  let svgEl: SVGSVGElement;
  /** After a flight the card waits for the pointer to move: nothing was hovered. */
  let armed = true;
  let armAt = { x: 0, y: 0 };

  function pointIn(kind: "bloom" | "chan", id: string, e: PointerEvent) {
    if (!armed && Math.hypot(e.clientX - armAt.x, e.clientY - armAt.y) > 3)
      armed = true;
    if (flying || e.pointerType === "touch" || !armed) return;
    hot = id;
    if (tipFor?.id !== id || tipFor.kind !== kind) tipFor = { kind, id };
  }
  function pointOut(id: string) {
    if (hot === id) hot = null;
    if (tipFor?.id === id) tipFor = null;
  }
  function focusIn(kind: "bloom" | "chan", id: string) {
    if (flying) return;
    hot = id;
    tipFor = { kind, id };
  }
  function onStageMove(e: PointerEvent) {
    if (!armed && Math.hypot(e.clientX - armAt.x, e.clientY - armAt.y) > 3)
      armed = true;
    if (hold && Math.hypot(e.clientX - hold.x0, e.clientY - hold.y0) > 10)
      cancelHold();
  }
  let lastPointer = { x: 0, y: 0 };
  function trackPointer(e: PointerEvent) {
    lastPointer = { x: e.clientX, y: e.clientY };
  }
  function disarm() {
    hot = null;
    tipFor = null;
    armed = false;
    armAt = lastPointer;
  }
  /** A circle's box on the stage at rest, in px. */
  const boxOf = (s: { x: number; y: number; r: number }): Rect => ({
    x0: cx + (s.x - s.r) * S,
    y0: cy + (s.y - s.r) * S,
    x1: cx + (s.x + s.r) * S,
    y1: cy + (s.y + s.r) * S,
  });
  $: tipBloom = tipFor ? (slotOf.get(tipFor.id) ?? null) : null;
  $: tipStream = tipBloom ? (frameStreams.get(tipBloom.id) ?? null) : null;
  // The card opens beside what it describes, on the side away from the seed:
  // never over the seed, the circle, nor the line.
  $: tipPos = (() => {
    if (!tipBloom || !tipW) return { x: -9999, y: -9999 };
    const b = tipBloom;
    const avoid: Rect[] = [boxOf(seed)];
    let target = boxOf(b);
    if (tipFor?.kind === "chan") {
      const m = channel(seed, b, 0).mid;
      target = {
        x0: cx + Math.min(m.x0, m.x1) * S - 10,
        x1: cx + Math.max(m.x0, m.x1) * S + 10,
        y0: cy + Math.min(m.y0, m.y1) * S - 10,
        y1: cy + Math.max(m.y0, m.y1) * S + 10,
      };
      avoid.push(boxOf(b));
    }
    return placeCard(
      { w: tipW, h: tipH },
      target,
      avoid,
      { w: freeW, h: stageH },
      { x: b.x, y: b.y },
      12,
      8,
      flower.blooms.filter((q) => q.id !== b.id).map(boxOf),
    );
  })();

  // ── Flights ─────────────────────────────────────────────────────────────

  let flying = false;
  /** The flight lands: the new frame's detail blooms in. */
  let landing = false;
  /** 0 → 1 as everything but the target circle fades away. */
  let fadeK = 0;
  let flyTarget: string | null = null;
  let raf = 0;
  /** The trail a flight is heading for — kept if the view closes mid-air. */
  let headingFor: Step[] | null = null;
  /** A move asked for mid-flight: it runs on landing, never dropped. */
  let queued: (() => void) | null = null;
  let viaKeyboard = false;

  /** Ends the running animation where it is (a flight called off). */
  let stopAnim: (() => void) | null = null;
  function animate(
    ms: number,
    step: (e: number, k: number) => void,
  ): Promise<void> {
    return new Promise((res) => {
      if (reducedMotion || ms <= 0) {
        step(1, 1);
        return res();
      }
      const t0 = performance.now();
      stopAnim = () => {
        cancelAnimationFrame(raf);
        stopAnim = null;
        res();
      };
      const f = (now: number) => {
        const k = Math.min(1, (now - t0) / ms);
        step(easeInOut(k), k);
        if (k < 1) raf = requestAnimationFrame(f);
        else {
          stopAnim = null;
          res();
        }
      };
      raf = requestAnimationFrame(f);
    });
  }
  /** Where a flight INTO a circle started: calling it off returns there. */
  let flightFrom: Cam | null = null;
  /**
   * The flight into a circle called off (its double tap opened the board
   * instead): the camera, the fade and the trail are back where they were,
   * so closing the board finds the noosphere as the person left it.
   */
  function abortFlight() {
    if (!flying || !flightFrom) return;
    const back = flightFrom;
    flightFrom = null;
    headingFor = null;
    queued = null;
    stopAnim?.();
    cam = back;
    fadeK = 0;
    flyTarget = null;
    flying = false;
  }
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

  async function land() {
    cam = HOME;
    fadeK = 0;
    flyTarget = null;
    landing = true;
    await tick();
    requestAnimationFrame(() => {
      flying = false;
      landing = false;
      // The top has no seed: the keyboard lands on its first circle.
      if (viaKeyboard)
        svgEl?.querySelector<SVGElement>(".seed, .bloom")?.focus();
      viaKeyboard = false;
      const next = queued;
      queued = null;
      next?.();
    });
  }

  /** Tap on a circle: fall into its flower — or, the way back, rise out. */
  async function enter(id: string) {
    if (flying) {
      queued = () => enter(id);
      return;
    }
    const at = trail.findIndex((s) => s.id === id);
    if (at >= 0) return goTo(at);
    if (focus && id === container) return up();
    const b = slotOf.get(id);
    if (!b) return;
    disarm();
    cancelHold();
    flying = true;
    flyTarget = id;
    headingFor = travel(trail, id, childRot(b));
    const from = cam;
    flightFrom = from;
    const to = { x: b.x, y: b.y, r: b.r };
    await animate(1000, (e, k) => {
      cam = lerpCam(from, to, e);
      fadeK = clamp01((k - 0.25) / 0.55);
    });
    // Called off mid-air (abortFlight has put everything back).
    if (!headingFor || !flightFrom) return;
    flightFrom = null;
    trail = headingFor;
    headingFor = null;
    await land();
  }

  /**
   * Out to the frame at trail index `depth` (−1: the top), one level at a
   * time — every frame between is flown through, never cut.
   */
  async function goTo(depth: number) {
    if (flying) {
      queued = () => goTo(depth);
      return;
    }
    const want = Math.max(0, depth + 1);
    if (want >= trail.length) return;
    disarm();
    cancelHold();
    flying = true;
    flightFrom = null;
    headingFor = trail.slice(0, want);
    while (trail.length > want) {
      const child = trail[trail.length - 1].id;
      const next = trail.slice(0, -1);
      const f = next.length ? next[next.length - 1] : null;
      const c = next.length > 1 ? next[next.length - 2].id : null;
      const b = flowerFor(f?.id ?? null, c, f?.rot ?? ROOT_ROT).blooms.find(
        (q) => q.id === child,
      );
      trail = next;
      if (!b) {
        cam = HOME;
        continue;
      }
      cam = { x: b.x, y: b.y, r: b.r };
      flyTarget = child;
      fadeK = 1;
      await tick();
      const from = cam;
      await animate(trail.length > want ? 600 : 900, (e, k) => {
        cam = lerpCam(from, HOME, e);
        fadeK = 1 - clamp01((k - 0.05) / 0.6);
      });
    }
    headingFor = null;
    await land();
  }
  const up = () => goTo(trail.length - 2);

  // ── Opening a hub: a double tap, a held press, Shift+Enter ──────────────

  /** Open `id`'s board (docking it first when it isn't), as "Open board" does. */
  function openHub(id: string | null) {
    if (!id) return;
    cancelHold();
    cancelPendingTap();
    lastTap = null;
    queued = null;
    const via = id === focus ? container : focus;
    if (!$dockEntries.some((e) => e.id === id))
      rememberBoard(id, nm(id), via ? { via } : {});
    onopen(id);
  }

  let lastTap: { id: string; at: number } | null = null;
  /** The click that ends a held press (it already opened the board). */
  let swallowClick = false;
  /** What pressed last: a mouse's single click waits to see if a second follows. */
  let pointerKind = "";
  /** A mouse click's flight, held back a moment in case it is a double click. */
  let pendingTap: { id: string; timer: ReturnType<typeof setTimeout> } | null =
    null;
  const CLICK_WAIT = 230;
  function cancelPendingTap() {
    if (pendingTap) clearTimeout(pendingTap.timer);
    pendingTap = null;
  }
  /**
   * A circle tapped: the first tap travels, a second quick one opens — and
   * the first one's flight never happens (a mouse waits a moment before it
   * flies; a touch flight already under way is called off and put back).
   */
  function tapCircle(id: string | null) {
    if (swallowClick) {
      swallowClick = false;
      return;
    }
    const now = performance.now();
    if (pendingTap) {
      const first = pendingTap.id;
      cancelPendingTap();
      if (id === first || id === null) return openHub(first);
    }
    const m = tapMeaning(lastTap, id, now, flying ? flyTarget : null);
    if (m.act === "open") {
      if (flying && m.id === flyTarget) abortFlight();
      return openHub(m.id);
    }
    if (!id) return;
    lastTap = { id, at: now };
    if (id === focus) return;
    if (pointerKind === "mouse" && !flying) {
      pendingTap = {
        id,
        timer: setTimeout(() => {
          pendingTap = null;
          enter(id);
        }, CLICK_WAIT),
      };
      return;
    }
    enter(id);
  }

  /** A press being held on a circle: its ring fills, then the board opens. */
  let hold: {
    id: string;
    x: number;
    y: number;
    r: number;
    x0: number;
    y0: number;
  } | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  function press(
    e: PointerEvent,
    id: string,
    s: { x: number; y: number; r: number },
  ) {
    swallowClick = false;
    pointerKind = e.pointerType;
    cancelHold();
    if (flying || e.button > 0 || !id) return;
    hold = {
      id,
      x: cx + s.x * S,
      y: cy + s.y * S,
      r: Math.max(s.r * S, 18) + 9,
      x0: e.clientX,
      y0: e.clientY,
    };
    holdTimer = setTimeout(() => {
      const target = hold?.id ?? null;
      hold = null;
      holdTimer = null;
      swallowClick = true;
      openHub(target);
    }, HOLD_MS);
  }
  function cancelHold() {
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = null;
    hold = null;
  }

  onDestroy(() => {
    alive = false;
    retries.forEach(clearTimeout);
    cancelPendingTap();
    if (bumpTimer) clearTimeout(bumpTimer);
    cancelHold();
    cancelAnimationFrame(raf);
    // Closed mid-flight: the destination is kept, not the hop it was on.
    if (headingFor) {
      kept.trail = headingFor;
      try {
        sessionStorage.setItem(TRAIL_KEY, JSON.stringify(headingFor));
      } catch {
        /* private mode */
      }
    }
  });

  // ── Gestures and keys ───────────────────────────────────────────────────

  let wheel: WheelState = { acc: 0, last: -1e9, lock: false };
  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const r = wheelGate(wheel, e.deltaY, performance.now());
    wheel = r.state;
    if (!r.fire || flying) return;
    if (r.fire === "out") {
      if (trail.length) up();
    } else {
      const el = (e.target as Element | null)?.closest?.("[data-kid]");
      const id = el?.getAttribute("data-kid");
      if (id) enter(id);
    }
  }

  function typing(e: KeyboardEvent): boolean {
    const el = e.target as HTMLElement | null;
    if (!el) return false;
    return (
      el.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) ||
      !!document.querySelector('[aria-modal="true"]')
    );
  }
  function onKey(e: KeyboardEvent) {
    if (typing(e)) return;
    const inScene = !!svgEl && svgEl.contains(e.target as Node);
    if (e.key === "Escape" && open && phone) {
      e.preventDefault();
      toggle();
    } else if (
      (e.key === "Escape" || (e.key === "Backspace" && inScene)) &&
      trail.length
    ) {
      e.preventDefault();
      e.stopPropagation();
      viaKeyboard = inScene;
      up();
    } else if (e.key === "Home" && inScene && trail.length) {
      e.preventDefault();
      viaKeyboard = true;
      goTo(-1);
    }
  }
  /** Enter travels in, Shift+Enter opens; arrows walk the circles in order. */
  function bloomKey(e: KeyboardEvent, id: string) {
    if (e.key === "Enter" && e.shiftKey) {
      e.preventDefault();
      openHub(id);
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      viaKeyboard = true;
      enter(id);
      return;
    }
    const step =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? -1
          : 0;
    if (!step) return;
    e.preventDefault();
    const i = kids.indexOf(id);
    const next = kids[(i + step + kids.length) % kids.length];
    svgEl
      ?.querySelector<SVGElement>(`.bloom[data-kid="${CSS.escape(next)}"]`)
      ?.focus();
  }
  function seedKey(e: KeyboardEvent) {
    if (e.key === "Enter" && e.shiftKey && focus) {
      e.preventDefault();
      openHub(focus);
    } else if (
      (e.key === "ArrowRight" || e.key === "ArrowDown") &&
      kids.length
    ) {
      e.preventDefault();
      svgEl
        ?.querySelector<SVGElement>(`.bloom[data-kid="${CSS.escape(kids[0])}"]`)
        ?.focus();
    }
  }

  /** A tap on the stage outside every circle: outside the rim it rises. */
  function onStageClick(e: MouseEvent) {
    const el = e.target as Element;
    if (el.closest(".bloom, .link, .seed, .crumbs, .tip")) return;
    if (flying) return tapCircle(null);
    const r = stageEl.getBoundingClientRect();
    const x = (e.clientX - r.left - cx) / S;
    const y = (e.clientY - r.top - cy) / S;
    if (Math.hypot(x, y) > 1.02 && trail.length) up();
  }

  // ── Federation: the pair's flow editor ──────────────────────────────────

  /**
   * Any line can be tuned: the frame's own channels and its partners' ties
   * to each other. The editor opens only on names the resolver has answered
   * for — a stale label would have the person tune flows with a holon they
   * mistook.
   */
  let tending = false;
  async function tend(home: string | null, partner: string) {
    if (!home || !ontend || tending) return;
    const here = focus;
    hot = null;
    tipFor = null;
    tending = true;
    try {
      if (unnamed(home) || unnamed(partner)) {
        asked.delete(home);
        asked.delete(partner);
        await learnNames([home, partner]);
      }
    } finally {
      tending = false;
    }
    if (focus !== here) return;
    // Never a stored label the resolver could not confirm: the short id then.
    const sure = (id: string) => sureName(id) || shortId(id);
    ontend(home, partner, sure(home), sure(partner));
  }

  // ── The card ────────────────────────────────────────────────────────────

  // The dock's drawer card (HolonDrawer) holding this view's list: the hubs
  // at the top, a holon's partners inside it. Docked to the right on a wide
  // screen; a sheet along the foot on a phone, closed until asked for.
  const OPEN_KEY = "kiosk_noo_drawer";
  let open = (() => {
    try {
      const kept = localStorage.getItem(OPEN_KEY);
      return kept === null ? !phone : kept !== "0";
    } catch {
      return !phone;
    }
  })();
  function toggle() {
    open = !open;
    try {
      localStorage.setItem(OPEN_KEY, open ? "1" : "0");
    } catch {
      /* private mode — the choice just won't survive a reload */
    }
  }

  $: leaf = !!focus && kids.length === 1 && kids[0] === container;

  /** Phone: the root crumb is the icon alone, and only the last two follow. */
  $: crumbs = trail
    .map((s, i) => ({ id: s.id, i }))
    .filter(({ i }) => !phone || i >= trail.length - 2);
</script>

<svelte:window on:keydown={onKey} on:pointermove={trackPointer} />

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div
  class="noo"
  class:phone
  class:paused
  bind:this={rootEl}
  bind:clientWidth={paneW}
  bind:clientHeight={paneH}
  on:click|stopPropagation
>
  <!-- The room the docked card takes: measured, never seen. -->
  <div
    class="gutter"
    bind:clientWidth={reserve}
    bind:clientHeight={TOP}
    aria-hidden="true"
  ></div>

  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div
    class="stage"
    bind:this={stageEl}
    on:wheel={onWheel}
    on:click={onStageClick}
    on:pointermove={onStageMove}
    on:pointerup={cancelHold}
    on:pointercancel={cancelHold}
    on:contextmenu={(e) => {
      if (hold || swallowClick) e.preventDefault();
    }}
  >
    {#if measured}
      <svg
        class="sky"
        class:flying
        class:landing
        class:lit={!!hot}
        class:top={!focus}
        bind:this={svgEl}
        width={stageW}
        height={stageH}
        {viewBox}
        role="group"
        aria-label={focus ? nm(focus) : $t("noo.root")}
      >
        <defs>
          <!-- A sphere's shading: light from the upper left, the far edge
               in shade. One for every holon, over whatever colour it wears. -->
          <radialGradient id="noo-shade" cx="0.34" cy="0.28" r="0.86">
            <stop offset="0" class="hi" />
            <stop offset="0.52" class="mid" />
            <stop offset="1" class="lo" />
          </radialGradient>
          <!-- The shadow a sphere leaves on the sky: only its edge shows. -->
          <radialGradient id="noo-shadow">
            <stop offset="0.72" class="s0" />
            <stop offset="1" class="s1" />
          </radialGradient>
          <!-- Each current's bed, from one holon's colour to the other's. -->
          {#each links as l, i (l.key)}
            <linearGradient
              id="noo-bed-{i}"
              gradientUnits="userSpaceOnUse"
              x1={l.span.x0}
              y1={l.span.y0}
              x2={l.span.x1}
              y2={l.span.y1}
            >
              <stop offset="0" class="bed-stop" style:--c={colorOf(l.a)} />
              <stop offset="1" class="bed-stop" style:--c={colorOf(l.b)} />
            </linearGradient>
          {/each}
        </defs>

        <g class="frame" style:opacity={1 - fadeK} aria-hidden={!focus}>
          {#if focus}
            <!-- The frame: the holon we are inside, a sphere holding its
                 partners. Its plain tint is what its circle ends a flight
                 on; the shading and the bound come up after the landing. -->
            <g style:--c={colorOf(focus)} aria-hidden="true">
              <circle class="shadow detail" cy="0.035" r="1.07" />
              <circle class="plate" r="1" />
              <circle class="shade detail" r="1" />
              <circle class="hull detail" r="1" />
            </g>
          {:else}
            <!-- The top: the Holosphere's own bound, round all of it. -->
            <circle class="hull top" r="1" />
          {/if}

          <!-- The currents: who is federated with whom, and what flows
               which way. -->
          <g class="links detail">
            {#each links as l, i (l.key)}
              <g
                class="link"
                class:tie={l.tie}
                class:quiet={l.quiet}
                class:hot={hot === l.b || (l.tie && hot === l.a)}
                class:dim={dimmed.has(l.a) || dimmed.has(l.b)}
                role="button"
                tabindex="0"
                aria-label={l.tie
                  ? $t("noo.pair", { a: nm(l.a), b: nm(l.b) })
                  : $t("noo.manage", { name: nm(l.b) })}
                on:click|stopPropagation={() => tend(l.a, l.b)}
                on:keydown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    tend(l.a, l.b);
                  }
                }}
                on:pointerenter={(e) => !l.tie && pointIn("chan", l.b, e)}
                on:pointermove={(e) => !l.tie && pointIn("chan", l.b, e)}
                on:pointerleave={() => !l.tie && pointOut(l.b)}
                on:focus={() => !l.tie && focusIn("chan", l.b)}
                on:blur={() => !l.tie && pointOut(l.b)}
              >
                <path class="bed" d={l.d} stroke="url(#noo-bed-{i})" />
                {#if l.quiet}<path class="rest" d={l.d} />{/if}
                {#if l.toB}
                  <g class="flow" style:--c={colorOf(l.a)}>
                    <path class="beads" d={l.toB} />
                    {#if l.headB}<path class="head" d={l.headB} />{/if}
                  </g>
                {/if}
                {#if l.toA}
                  <g class="flow" style:--c={colorOf(l.b)}>
                    <path class="beads" d={l.toA} />
                    {#if l.headA}<path class="head" d={l.headA} />{/if}
                  </g>
                {/if}
                <path class="hit" d={l.d} />
              </g>
            {/each}
          </g>
        </g>

        <!-- The circles: each a holon, as its orb is in the Holosphere. -->
        <g class="blooms">
          {#each flower.blooms as b (b.id)}
            {@const target = flyTarget === b.id}
            {@const m = target ? minis.get(b.id) : undefined}
            {@const mk = markPlace(b.r * S)}
            <g
              class="bloom"
              class:hot={hot === b.id}
              class:far={!!near && !near.has(b.id)}
              class:dim={dimmed.has(b.id)}
              class:back={b.id === container}
              class:cell={isCell(b.id)}
              class:target
              data-kid={b.id}
              role="button"
              tabindex="0"
              aria-keyshortcuts="Enter Shift+Enter"
              aria-label={b.id === container
                ? `${nm(b.id)} — ${$t("noo.wayBack")}`
                : $t("noo.enter", { name: nm(b.id) })}
              style="--c: {colorOf(b.id)};{inkStyle(b.id)} --k: {target
                ? fadeK
                : 0};{flying ? ` opacity: ${target ? 1 : 1 - fadeK};` : ''}"
              on:click|stopPropagation={() => tapCircle(b.id)}
              on:pointerdown={(e) => press(e, b.id, b)}
              on:keydown={(e) => bloomKey(e, b.id)}
              on:pointerenter={(e) => pointIn("bloom", b.id, e)}
              on:pointermove={(e) => pointIn("bloom", b.id, e)}
              on:pointerleave={() => pointOut(b.id)}
              on:focus={() => focusIn("bloom", b.id)}
              on:blur={() => pointOut(b.id)}
            >
              <circle
                class="shadow"
                cx={b.x}
                cy={b.y + b.r * 0.09}
                r={b.r * 1.15}
              />
              <circle class="disc" cx={b.x} cy={b.y} r={b.r} />
              {#if m}
                <!-- What is inside, coming up as the camera closes in. -->
                <g
                  class="mini"
                  transform="translate({b.x} {b.y}) scale({b.r})"
                  aria-hidden="true"
                >
                  {#each m.blooms as q (q.id)}
                    <circle
                      class="mkid"
                      style:--c={colorOf(q.id)}
                      cx={q.x}
                      cy={q.y}
                      r={q.r}
                    />
                  {/each}
                  <circle class="mseed" r={m.hub} />
                </g>
              {/if}
              <circle class="shade" cx={b.x} cy={b.y} r={b.r} />
              <g
                class="mark"
                aria-hidden="true"
                transform="translate({b.x - b.r * mk.half} {b.y -
                  b.r * (mk.half + mk.rise)}) scale({(2 * b.r * mk.half) /
                  IDENTICON_SIZE})"
              >
                {#each identiconCells(b.id) as [c, r] (c * IDENTICON_SIZE + r)}
                  <rect x={c} y={r} width="1" height="1" />
                {/each}
              </g>
              <circle class="hit" cx={b.x} cy={b.y} r={Math.max(b.r, 22 / S)} />
            </g>
          {/each}
        </g>

        <!-- The seed: the frame's own holon. The top has none. -->
        {#if focus}
          {@const mk = markPlace(flower.hub * S)}
          <g
            class="seed"
            tabindex="0"
            role="button"
            aria-keyshortcuts="Shift+Enter"
            aria-label={nm(focus)}
            style="--c: {colorOf(focus)};{inkStyle(focus)} opacity: {1 - fadeK}"
            on:click|stopPropagation={() => tapCircle(focus)}
            on:pointerdown={(e) => focus && press(e, focus, seed)}
            on:keydown={seedKey}
          >
            <circle
              class="shadow"
              cy={flower.hub * 0.09}
              r={flower.hub * 1.15}
            />
            <circle class="disc" r={flower.hub} />
            <circle class="shade" r={flower.hub} />
            <g
              class="mark"
              aria-hidden="true"
              transform="translate({-flower.hub * mk.half} {-flower.hub *
                (mk.half + mk.rise)}) scale({(2 * flower.hub * mk.half) /
                IDENTICON_SIZE})"
            >
              {#each identiconCells(focus) as [c, r] (c * IDENTICON_SIZE + r)}
                <rect x={c} y={r} width="1" height="1" />
              {/each}
            </g>
          </g>
        {/if}
      </svg>

      <!-- Names, in real pixels over the scene; hidden while flying. -->
      <svg
        class="names"
        class:flying
        class:landing
        width={stageW}
        height={stageH}
        aria-hidden="true"
      >
        {#each labels as l (l.id + (l.hub ? ":hub" : ""))}
          <text
            class="lbl"
            class:hub={l.hub}
            class:far={!l.hub && !!near && !near.has(l.id)}
            class:dim={!l.hub && dimmed.has(l.id)}
            class:pending={l.pending}
            style={inkStyle(l.id)}
            font-size={l.fit.px}
          >
            {#each l.fit.lines as line, i (i)}<tspan
                x={l.x}
                y={top0(l) + i * l.fit.px * LEAD}>{line}</tspan
              >{/each}
          </text>
        {/each}
        {#if hold}
          <circle class="hold-track" cx={hold.x} cy={hold.y} r={hold.r} />
          <circle
            class="hold"
            cx={hold.x}
            cy={hold.y}
            r={hold.r}
            style="--len: {2 * Math.PI * hold.r}px; --ms: {HOLD_MS}ms"
            transform="rotate(-90 {hold.x} {hold.y})"
          />
        {/if}
      </svg>
    {/if}

    {#if tipFor && tipBloom}
      {@const b = tipBloom}
      {@const s = tipStream}
      <div
        class="tip"
        class:sized={!!tipW}
        role="tooltip"
        bind:clientWidth={tipW}
        bind:clientHeight={tipH}
        style="left: {tipPos.x}px; top: {tipPos.y}px"
      >
        {#if tipFor.kind === "chan" && focus}
          <strong>{$t("noo.pair", { a: nm(focus), b: nm(b.id) })}</strong>
        {:else}
          <strong>{shown(b.id)}</strong>
          <span class="flow">
            {#if isCell(b.id)}{$t("noo.place")} ·
            {/if}{#if partnerMap.has(b.id)}{$t("noo.partners", {
                n: partnerMap.get(b.id)?.length ?? 0,
              })}{:else}{$t("noo.loadingShort")}{/if}{#if b.id === container}
              · {$t("noo.cameFrom")}{/if}
          </span>
        {/if}
        {#if focus && s}
          {#if s.inbound.length}
            <span class="flow"
              ><b>{$t("noo.in")}</b> {lensList(s.inbound).join(", ")}</span
            >
          {/if}
          {#if s.outbound.length}
            <span class="flow"
              ><b>{$t("noo.out")}</b> {lensList(s.outbound).join(", ")}</span
            >
          {/if}
          {#if !s.inbound.length && !s.outbound.length && tipFor.kind === "chan"}
            <span class="flow">{$t("noo.quietLink")}</span>
          {/if}
        {/if}
      </div>
    {/if}

    <!-- The trail: every frame entered, each a way back to it. The top is
         where the view's own tab already says we are: no trail there. -->
    {#if trail.length}
      <nav class="crumbs" aria-label={$t("noo.trail")}>
        <button
          type="button"
          class="crumb root"
          aria-label={$t("noo.root")}
          on:click|stopPropagation={() => goTo(-1)}
        >
          <Icon name="metatron" />{#if !phone}<span>{$t("noo.root")}</span>{/if}
        </button>
        {#if phone && trail.length > 2}
          <span class="sep" aria-hidden="true"
            ><Icon name="chevron-right" /></span
          >
          <button
            type="button"
            class="crumb more"
            aria-label={$t("noo.up", { name: nm(trail[trail.length - 3].id) })}
            on:click|stopPropagation={() => goTo(trail.length - 3)}>…</button
          >
        {/if}
        {#each crumbs as c (c.id + c.i)}
          <span class="sep" aria-hidden="true"
            ><Icon name="chevron-right" /></span
          >
          <button
            type="button"
            class="crumb"
            class:here={c.i === trail.length - 1}
            aria-current={c.i === trail.length - 1 ? "location" : undefined}
            on:click|stopPropagation={() => goTo(c.i)}
          >
            <span class="ctext">{nm(c.id)}</span>
          </button>
        {/each}
      </nav>
    {/if}
  </div>

  <!-- The card: the dock's drawer, listing what this frame holds. -->
  <aside
    class="drawer"
    class:open
    aria-label={focus ? nm(focus) : $t("dock.drawer")}
  >
    <button type="button" class="handle" aria-expanded={open} on:click={toggle}>
      {#if focus}
        <span
          class="mark"
          style="--c: {colorOf(focus)};{inkStyle(focus)}"
          aria-hidden="true"><Identicon seed={focus} /></span
        >
        <span class="handle__title">
          <strong class:pending={naming(focus)}>{nm(focus)}</strong>
          <small>{$t("noo.partners", { n: kids.length })}</small>
        </span>
      {:else}
        <Icon name="list" />
        <span class="handle__label">{$t("dock.drawer")}</span>
        <span class="n">{rootIds.length}</span>
      {/if}
      <span class="chev" aria-hidden="true"
        ><Icon name={open ? "chevron-down" : "chevron-up"} /></span
      >
    </button>

    {#if open}
      <div class="body">
        {#if focus}
          <div class="acts">
            <button type="button" class="go" on:click={() => openHub(focus)}>
              {$t("noo.open")}
            </button>
          </div>
          {#if leaf && container}
            <p class="hint">
              {$t("noo.onlyWith", { name: nm(focus), other: nm(container) })}
            </p>
          {:else if !kids.length}
            <p class="hint" role="status">
              {reading ? $t("noo.loading") : $t("noo.lonely")}
            </p>
          {/if}
        {/if}
        {#if flower.blooms.length}
          <ul>
            {#each flower.blooms as b (b.id)}
              {@const s = frameStreams.get(b.id)}
              {@const n = partnerMap.get(b.id)?.length ?? 0}
              <li class:hot={hot === b.id} data-row={b.id}>
                <button
                  type="button"
                  class="row"
                  aria-label={$t("noo.enter", { name: nm(b.id) })}
                  on:click={() => enter(b.id)}
                  on:pointerenter={() => (hot = b.id)}
                  on:pointerleave={() => hot === b.id && (hot = null)}
                >
                  <span
                    class="mark"
                    style="--c: {colorOf(b.id)};{inkStyle(b.id)}"
                    aria-hidden="true"><Identicon seed={b.id} /></span
                  >
                  <span class="rtext">
                    <span class="label" class:pending={naming(b.id)}
                      >{shown(b.id)}</span
                    >
                    {#if !focus}
                      {#if n}<small>{$t("noo.partners", { n })}</small>{/if}
                    {:else}
                      {#if b.id === container}
                        <small>{$t("noo.wayBack")}</small>
                      {/if}
                      {#if s?.inbound.length}
                        <small
                          ><b>{$t("noo.in")}</b>
                          {lensList(s.inbound).join(", ")}</small
                        >
                      {/if}
                      {#if s?.outbound.length}
                        <small
                          ><b>{$t("noo.out")}</b>
                          {lensList(s.outbound).join(", ")}</small
                        >
                      {/if}
                      {#if b.id !== container && !s?.inbound.length && !s?.outbound.length}
                        <small>{$t("noo.quietLink")}</small>
                      {/if}
                    {/if}
                  </span>
                </button>
                {#if focus && ontend}
                  <button
                    type="button"
                    class="tune"
                    aria-label={$t("noo.manage", { name: nm(b.id) })}
                    title={$t("noo.manage", { name: nm(b.id) })}
                    disabled={tending || naming(b.id) || naming(focus)}
                    on:click={() => tend(focus, b.id)}
                    ><Icon name="sliders" /></button
                  >
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}
  </aside>
</div>

<style>
  /* Fills the sky between the bar and the tray, like the People view.
     Above the gravity field (z 2), under the bar and the tray (z 6). It has
     no ground of its own: the dock's sky is the ground, as for the orbs. */
  .noo {
    position: absolute;
    inset: calc(env(safe-area-inset-top) + 4.4rem) 0
      calc(var(--dock-tray) + 0.4rem) 0;
    z-index: 4;
    text-transform: none;
    letter-spacing: 0;
  }
  @media (max-width: 40rem) {
    .noo {
      top: calc(env(safe-area-inset-top) + 7.6rem);
    }
  }

  /* As wide as the docked card and its margins (see .drawer), as tall as
     the trail's row (see .crumbs): the script reads both and fits the
     flower in the rest. */
  .gutter {
    position: absolute;
    top: 0;
    right: 0;
    width: calc(
      min(18rem, 100% - 2rem) + env(safe-area-inset-right) + var(--frame, 0px) +
        1.6rem
    );
    height: calc(var(--frame, 0px) + 44px + 0.6rem);
    visibility: hidden;
    pointer-events: none;
  }
  @media (max-width: 40rem) {
    .gutter {
      width: 0;
    }
  }

  .stage {
    position: absolute;
    inset: 0;
    overflow: hidden;
    touch-action: manipulation;
    -webkit-touch-callout: none;
  }
  .sky,
  .names {
    position: absolute;
    inset: 0;
    display: block;
    user-select: none;
    -webkit-user-select: none;
  }
  .names {
    pointer-events: none;
    overflow: visible;
  }
  /* SVG outlines are drawn in user units — at this zoom a 2px ring would
     swallow the flower. We draw our own. */
  .sky :focus {
    outline: none;
  }

  /* A holon is drawn as its orb is in the Holosphere (DockView .orb): its
     own colour — the note its cards and board wear (lib/palette) — with a
     rim of that note pulled toward the ink. Opaque here, so the lines
     running centre to centre under the orbs show only between them — which
     is why a circle steps back (.far, .dim) by paling, never by fading. */
  .disc,
  .mkid,
  .mseed {
    fill: color-mix(in srgb, var(--c) var(--mix, 62%), var(--paper));
    stroke: color-mix(in srgb, var(--c) 70%, var(--ink));
    stroke-opacity: var(--rim, 1);
    stroke-width: 2px;
    vector-effect: non-scaling-stroke;
  }
  .disc {
    transition:
      fill 0.2s ease,
      stroke-opacity 0.2s ease;
  }
  .sky.flying .disc {
    transition: none;
  }
  /* And a holon is a sphere: one shading for all — light from the upper
     left, the far edge in shade — and the soft shadow it leaves on the sky. */
  #noo-shade .hi {
    stop-color: #fff;
    stop-opacity: 0.62;
  }
  #noo-shade .mid {
    stop-color: #fff;
    stop-opacity: 0;
  }
  #noo-shade .lo {
    stop-color: #1c302e;
    stop-opacity: 0.15;
  }
  #noo-shadow .s0 {
    stop-color: #1c302e;
    stop-opacity: 0.2;
  }
  #noo-shadow .s1 {
    stop-color: #1c302e;
    stop-opacity: 0;
  }
  :global(:root[data-theme="dark"]) #noo-shade .hi {
    stop-opacity: 0.2;
  }
  :global(:root[data-theme="dark"]) #noo-shade .lo {
    stop-color: #000;
    stop-opacity: 0.34;
  }
  :global(:root[data-theme="dark"]) #noo-shadow .s0 {
    stop-color: #000;
    stop-opacity: 0.5;
  }
  :global(:root[data-theme="dark"]) #noo-shadow .s1 {
    stop-color: #000;
  }
  .shade {
    fill: url(#noo-shade);
    pointer-events: none;
    transition: opacity 0.35s ease;
  }
  .shadow {
    fill: url(#noo-shadow);
    pointer-events: none;
    transition: opacity 0.35s ease;
  }
  .plate {
    fill: color-mix(in srgb, var(--c) 24%, var(--paper));
    pointer-events: none;
  }
  /* The Holosphere's bound (DockView .bound): a soft dashed hull, slowly
     drifting — round the holon we are in, and round all of them at the top. */
  .hull {
    fill: none;
    stroke: color-mix(in srgb, var(--c) 70%, var(--ink));
    stroke-opacity: 0.5;
    stroke-width: 1.5px;
    stroke-dasharray: 8 8;
    vector-effect: non-scaling-stroke;
    pointer-events: none;
    animation: noo-drift 40s linear infinite;
  }
  .hull.top {
    fill: color-mix(in srgb, var(--teal) 6%, transparent);
    stroke: color-mix(in srgb, var(--teal) 45%, transparent);
    stroke-opacity: 1;
  }
  @keyframes noo-drift {
    to {
      stroke-dashoffset: -320;
    }
  }
  /* The circle flown into becomes the plate on the way (--k: 0 → 1), so
     the landing changes nothing. */
  .bloom.target .disc {
    fill: color-mix(in srgb, var(--c) calc(62% - 38% * var(--k)), var(--paper));
    stroke-opacity: calc(1 - var(--k));
  }
  .bloom.target .shade,
  .bloom.target .shadow {
    opacity: calc(1 - var(--k));
    transition: none;
  }
  .mark {
    fill: var(--on-c, var(--ink));
    shape-rendering: crispEdges;
    pointer-events: none;
    transition: opacity 0.35s ease;
  }
  .bloom.target .mark {
    opacity: calc(1 - var(--k));
    transition: none;
  }
  .mini {
    opacity: var(--k);
    pointer-events: none;
  }

  /* Detail (names, marks, lines) steps aside for a flight and returns
     after the landing. */
  .detail,
  .names {
    transition: opacity 0.35s ease;
  }
  .sky.flying .detail,
  .names.flying,
  .names.landing {
    opacity: 0 !important;
    transition: opacity 0.15s ease;
  }
  .sky.landing .mark,
  .sky.landing .blooms .shade,
  .sky.landing .blooms .shadow,
  .sky.landing .seed .shade,
  .sky.landing .seed .shadow {
    opacity: 0;
    transition: none;
  }

  /* Currents. The bed joins two holons in their two colours; what flows
     travels on it as beads, in the colour of the holon it leaves, to an
     arrowhead at the holon it reaches. A bed with a dotted thread and no
     beads: federated, nothing flowing yet (the Holosphere's own tie). */
  .link {
    cursor: pointer;
    transition: opacity 0.2s ease;
  }
  /* A current wears its holon's colour made vivid: the note palette is
     pastel by day and muted by night, and a thin stream of it would not
     read on the sky. */
  .bed-stop,
  .flow {
    --v: color-mix(in srgb, var(--c) 55%, var(--ink));
  }
  @supports (color: oklch(from red l c h)) {
    .bed-stop,
    .flow {
      --v: oklch(from var(--c) calc(l - 0.24) calc(c * 2.6 + 0.05) h);
    }
    :global(:root[data-theme="dark"]) .bed-stop,
    :global(:root[data-theme="dark"]) .flow {
      --v: oklch(from var(--c) calc(l + 0.3) calc(c * 2 + 0.04) h);
    }
  }
  .bed-stop {
    stop-color: var(--v);
  }
  .link .bed {
    fill: none;
    stroke-width: 12px;
    stroke-opacity: 0.3;
    stroke-linecap: round;
    vector-effect: non-scaling-stroke;
    transition: stroke-opacity 0.2s ease;
  }
  .link.tie .bed {
    stroke-width: 9px;
    stroke-opacity: 0.24;
  }
  .link.quiet .bed {
    stroke-opacity: 0.16;
  }
  .link .rest {
    fill: none;
    stroke: color-mix(in srgb, var(--teal) 45%, var(--line));
    stroke-width: 1.5px;
    stroke-dasharray: 2 7;
    stroke-linecap: round;
    vector-effect: non-scaling-stroke;
  }
  .link .beads {
    fill: none;
    stroke: var(--v);
    stroke-width: 4.4px;
    stroke-linecap: round;
    stroke-dasharray: 0 14;
    vector-effect: non-scaling-stroke;
    animation: noo-flow 1.5s linear infinite;
  }
  .link.tie .beads {
    stroke-width: 3.6px;
  }
  .link .head {
    fill: var(--v);
  }
  @keyframes noo-flow {
    to {
      stroke-dashoffset: -14;
    }
  }
  /* At the top the hubs stand close and their ties run under one another:
     the beds alone say who is joined, and a hub's own currents come up
     when it is under the pointer. */
  .flow {
    transition: opacity 0.2s ease;
  }
  .sky.top .link:not(.hot):not(:hover):not(:focus-visible) .flow {
    opacity: 0;
  }
  .sky.top .link:not(.hot):not(:hover):not(:focus-visible) .beads,
  /* Nothing moves under a dialog, nor in mid-flight. */
  .paused .beads,
  .paused .hull,
  .sky.flying .beads {
    animation-play-state: paused;
  }
  .link .hit {
    fill: none;
    stroke: transparent;
    stroke-width: 28px;
    stroke-linecap: butt;
    vector-effect: non-scaling-stroke;
  }
  .link.hot .bed,
  .link:hover .bed,
  .link:focus-visible .bed {
    stroke-opacity: 0.62;
  }
  .link:focus-visible .hit {
    stroke: color-mix(in srgb, var(--teal) 16%, transparent);
  }
  .lit .link:not(.hot) {
    opacity: 0.3;
  }
  .link.dim {
    opacity: 0.2;
  }

  .bloom {
    cursor: pointer;
  }
  .bloom .hit {
    fill: transparent;
  }
  /* The way back out: the circle we came in through. */
  .bloom.back .disc {
    stroke-dasharray: 5 4;
  }
  .bloom.hot .disc {
    stroke-width: 3px;
  }
  .bloom:focus-visible .disc,
  .seed:focus-visible .disc {
    stroke: var(--teal);
    stroke-width: 4px;
  }
  .bloom.far {
    --mix: 34%;
    --rim: 0.45;
  }
  .bloom.far .mark,
  .bloom.far .shadow {
    opacity: 0.4;
  }
  /* Filtered out by the search. */
  .bloom.dim {
    --mix: 16%;
    --rim: 0.25;
  }
  .bloom.dim .mark,
  .bloom.dim .shadow {
    opacity: 0.2;
  }
  .seed {
    cursor: pointer;
  }

  /* Names: set in pixels, in the ink that reads on the holon's colour. */
  .lbl {
    font-weight: 700;
    text-anchor: middle;
    fill: var(--on-c, var(--ink));
    transition: opacity 0.2s ease;
  }
  /* A name the resolver is still asked for: a stand-in, quieter. */
  .lbl.pending {
    opacity: 0.6;
  }
  .lbl.far {
    opacity: 0.45;
  }
  .lbl.dim {
    opacity: 0.2;
  }
  .hold-track {
    fill: none;
    stroke: color-mix(in srgb, var(--teal) 22%, transparent);
    stroke-width: 5px;
  }
  .hold {
    fill: none;
    stroke: var(--teal);
    stroke-width: 5px;
    stroke-linecap: round;
    stroke-dasharray: var(--len);
    stroke-dashoffset: var(--len);
    animation: hold calc(var(--ms) - 100ms) linear 100ms forwards;
  }
  @keyframes hold {
    to {
      stroke-dashoffset: 0;
    }
  }

  /* The hover card: beside what it describes, kept inside the stage. */
  .tip {
    position: absolute;
    z-index: 6;
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    width: max-content;
    max-width: 15rem;
    padding: 0.45rem 0.75rem;
    border-radius: 14px;
    background: var(--card);
    border: 1.5px solid var(--line);
    box-shadow: var(--shadow-soft);
    pointer-events: none;
    font-size: 0.88rem;
    color: var(--ink);
    visibility: hidden;
  }
  .tip.sized {
    visibility: visible;
  }
  .tip strong {
    font-weight: 700;
    overflow-wrap: anywhere;
  }
  .flow,
  .rtext small {
    font-size: 0.78rem;
    line-height: 1.35;
    color: var(--ink-soft);
  }
  .flow b,
  .rtext small b {
    font-weight: 700;
    color: var(--ink);
  }

  /* The trail, over the stage's top corner, in line with the top bar —
     one row, pills like the bar's own. */
  .crumbs {
    position: absolute;
    left: calc(env(safe-area-inset-left) + var(--frame, 0px) + 0.9rem);
    top: var(--frame, 0px);
    right: 0.75rem;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 0.2rem;
    overflow: hidden;
    pointer-events: none;
    padding: 2px 2px 14px;
  }
  .crumb {
    pointer-events: auto;
    flex: 0 1 auto;
    box-sizing: border-box;
    min-width: 44px;
    height: 44px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    max-width: 13rem;
    padding: 0 0.9rem;
    border-radius: 999px;
    background: color-mix(in srgb, var(--card) 90%, transparent);
    box-shadow: var(--shadow-soft);
    backdrop-filter: blur(6px);
    color: var(--ink-soft);
    font-size: 0.88rem;
    font-weight: 700;
    white-space: nowrap;
  }
  .crumb.root {
    flex: none;
  }
  .crumb.here {
    color: var(--ink);
  }
  .phone .crumb {
    max-width: 9.5rem;
  }
  .ctext {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .crumb:active {
    transform: scale(0.96);
  }
  .sep {
    flex: none;
    display: inline-flex;
    color: var(--muted);
    font-size: 0.85rem;
  }

  /* The card is the dock's drawer (HolonDrawer .drawer), in the very place
     it holds over the Holosphere and the Geosphere: docked to the right
     edge under the bar; a sheet along the foot on a phone. Closed, it is
     just its handle. */
  .drawer {
    position: absolute;
    right: calc(env(safe-area-inset-right) + var(--frame, 0px) + 0.8rem);
    top: var(--frame, 0px);
    z-index: 7;
    width: min(18rem, calc(100% - 2rem));
    max-height: calc(100% - var(--frame, 0px) - 0.4rem);
    display: flex;
    flex-direction: column;
    background: var(--card);
    border: 1.5px solid var(--line);
    border-radius: 14px;
    box-shadow: var(--shadow-soft);
    overflow: hidden;
  }
  .drawer:not(.open) {
    width: auto;
    max-width: min(18rem, calc(100% - 2rem));
  }
  .handle {
    flex: none;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 44px;
    padding: 0.4rem 0.8rem;
    font-family: inherit;
    font-size: 0.82rem;
    font-weight: 700;
    color: var(--ink);
    text-align: left;
  }
  .handle__label {
    flex: 1;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .handle__title {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .handle__title strong {
    font-size: 0.98rem;
    font-weight: 700;
    line-height: 1.25;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .handle__title small {
    font-size: 0.78rem;
    font-weight: 500;
    color: var(--ink-soft);
  }
  .n {
    padding: 0.05rem 0.45rem;
    border-radius: 999px;
    background: var(--ghost);
    font-size: 0.72rem;
  }
  .chev {
    display: grid;
    color: var(--ink-soft);
  }
  .body {
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-top: 1px solid var(--line);
  }
  .acts {
    flex: none;
    display: flex;
    padding: 0.6rem 0.7rem 0.5rem;
  }
  .go {
    flex: 1;
    min-height: 44px;
    padding: 0 0.8rem;
    border-radius: 12px;
    background: var(--teal);
    color: var(--on-teal);
    font-size: 0.9rem;
    font-weight: 700;
  }
  .go:active {
    transform: scale(0.98);
  }
  ul {
    margin: 0;
    padding: 0 0.3rem 0.4rem;
    list-style: none;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior: contain;
  }
  li {
    display: flex;
    align-items: stretch;
    border-top: 1px solid var(--line);
  }
  li:first-child {
    border-top: 0;
  }
  .acts + ul li:first-child {
    border-top: 1px solid var(--line);
  }
  li.hot {
    background: var(--teal-wash);
  }
  .row {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-height: 48px;
    padding: 0.4rem 0.4rem;
    text-align: left;
    font-family: inherit;
    font-size: 0.95rem;
    color: var(--ink);
  }
  .row:active {
    opacity: 0.7;
  }
  .drawer .mark {
    flex: none;
    display: grid;
    place-items: center;
    width: 1.9rem;
    height: 1.9rem;
    border-radius: 50%;
    background: var(--c);
    color: var(--on-c, var(--ink));
    overflow: hidden;
  }
  .drawer .mark :global(svg) {
    width: 70%;
    height: 70%;
  }
  .rtext {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rtext small {
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .tune {
    flex: none;
    width: 44px;
    display: grid;
    place-items: center;
    color: var(--ink-soft);
    font-size: 1.1rem;
  }
  .tune:hover:not(:disabled) {
    color: var(--teal-ink);
  }
  .tune:disabled {
    opacity: 0.4;
  }
  .hint {
    margin: 0.5rem 0.9rem 0.7rem;
    font-size: 0.88rem;
    color: var(--ink-soft);
  }
  .acts + .hint {
    margin-top: 0.1rem;
  }
  /* A name the resolver is still asked for: a stand-in, quieter. */
  .pending {
    color: var(--ink-soft);
  }

  @media (max-width: 40rem) {
    .drawer {
      top: auto;
      left: calc(env(safe-area-inset-left) + 0.6rem);
      right: calc(env(safe-area-inset-right) + 0.6rem);
      bottom: 0.2rem;
      width: auto;
      max-height: 60%;
    }
    .drawer:not(.open) {
      left: auto;
      max-width: calc(100% - 1.2rem);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .detail,
    .names,
    .mark,
    .link,
    .disc,
    .lbl {
      transition: none;
    }
    .shade,
    .shadow,
    .flow {
      transition: none;
    }
    .beads,
    .hull {
      animation: none;
    }
    .hold {
      animation-duration: 1ms;
      animation-delay: calc(var(--ms) - 1ms);
    }
  }
</style>
