<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // Where a pot's money goes, as something a hand can set: a list of who it
  // passes money to, each with a share to type, and what stays. Adding is
  // one sheet — pick pots and people, or name a pot that does not exist yet
  // and it is started and added in the same tap, as many as wanted — and new
  // arrivals get an equal share. The account page, the split page and the
  // popup on the flow all show this.
  //
  // Underneath, a share is a ring: an inner ring weighs more than the one
  // outside it (core's `allocate`). Typed shares are fitted to rings by core
  // (`setShare`), and the rings themselves are under "Advanced" for whoever
  // wants them. Every figure on screen is core's (`previewDraft`),
  // recomputed on each touch; only a steward's save counts — anyone else
  // sees the same list without the controls.
  //
  // A change is a PROPOSAL to the pot's admins (core's `split-proposals`):
  // it applies once more than half of them said yes — at once, with one
  // admin, so for them adding is saving. Open proposals are listed here;
  // "see it" lays one over the draft, so its numbers (and the scene behind)
  // show what it would do.
  //
  // What it would pay is also handed out as it changes (`onPreview`), so the
  // navigator behind the popup can draw the draft while the shares move.
  import {
    SPLIT_LOOP,
    addRecipient,
    draftChanges,
    draftWithSave,
    holonsAbove,
    isKeyOrLink,
    previewDraft,
    removeRecipient,
    seatableParty,
    setKeep,
    setRing,
    setRingCount,
    setResourced,
    setShare,
    setSteepness,
    shareChanges,
    MAX_SPLIT_RINGS,
    splitQuorum,
    type ShareChange,
    type SplitDraft,
    type SplitPreview,
    type SplitPreviewRow,
    type SplitProposal,
    type SplitProposalsContext,
    type SplitRecipient,
  } from "@holons/core/flows";
  import { shortId } from "@holons/core/identity";
  import { isHolonId } from "@holons/core/protocol";
  import { beforeNavigate } from "$app/navigation";
  import { createEventDispatcher, onDestroy, tick } from "svelte";
  import BottomSheet from "./BottomSheet.svelte";
  import Icon from "./Icon.svelte";
  import KindChip from "./KindChip.svelte";
  import { canSteer } from "$lib/account";
  import { currentUser } from "$lib/auth";
  import { failure } from "$lib/format";
  import { index, labelOf } from "$lib/graph";
  import { t, pctOf } from "$lib/i18n";
  import { showNotice } from "$lib/notice";
  import {
    learnNames,
    learnPotNames,
    nameLocally,
    personNames,
    potNames,
  } from "$lib/names";
  import { potFinder } from "$lib/discover";
  import type { HolonSearchHit } from "@holons/core/holosphere";
  import { sessionKeyPub } from "$lib/sessionKey";
  import {
    decide,
    loadSplit,
    propose,
    readProposals,
    withdraw,
  } from "$lib/split";
  import { recallStarted, start } from "$lib/start";
  import { hrefFor } from "$lib/urls";

  /** The holon whose split this is. */
  export let holon: string;
  /** The draft as it would pay, against the split as stored; null when gone. */
  export let onPreview: (
    p: { before: SplitPreview; now: SplitPreview } | null,
  ) => void = () => {};
  /** Open the "add" sheet once the split has been read (`?add=1`). */
  export let adding = false;
  /** A pot to add once the split has been read: "add it to this one", from its own page. */
  export let seat = "";

  const dispatch = createEventDispatcher<{ saved: void }>();

  let before: SplitDraft | null = null;
  let draft: SplitDraft | null = null;
  let steer = false;
  let ctx: SplitProposalsContext | null = null;
  /** The proposal laid over the draft, to see it. */
  let seeing: string | null = null;
  let note = "";
  let state: "loading" | "ready" | "unreadable" = "loading";
  const READ_MS = 15_000;
  let readFor = "";
  /** The shares a hand typed since the split was read, as typed: they hold while others give way. */
  let asked: Record<string, number> = {};
  /** The rows in the order they were read: a share being typed does not move its row. */
  let order: string[] = [];
  const byShare = (d: SplitDraft | null) =>
    d
      ? [...previewDraft(d).rows]
          .sort(
            (a, z) =>
              z.percentage - a.percentage || a.name.localeCompare(z.name),
          )
          .map((r) => r.id)
      : [];

  async function read(id: string) {
    state = "loading";
    // Relays that never answer must not leave the page on "Reading…".
    const late = new Promise<null>((r) => setTimeout(() => r(null), READ_MS));
    const all = await Promise.race([
      Promise.all([loadSplit(id), canSteer(id), readProposals(id)]),
      late,
    ]);
    if (id !== holon) return;
    if (!all) {
      state = "unreadable";
      return;
    }
    const [loaded, mayEdit, props] = all;
    before = loaded;
    draft = loaded;
    steer = mayEdit;
    ctx = props;
    seeing = null;
    asked = {};
    order = byShare(loaded);
    state = loaded ? "ready" : "unreadable";
    if (loaded && mayEdit) void seatAsked();
  }
  // Read again when the account changes: signing in may make this editable.
  $: {
    const key = `${holon}:${$currentUser?.id ?? ""}:${$sessionKeyPub ?? ""}`;
    if (holon && key !== readFor) {
      readFor = key;
      void read(holon);
    }
  }

  $: preview = draft ? previewDraft(draft) : null;
  $: stored = before ? previewDraft(before) : null;
  $: onPreview(stored && preview ? { before: stored, now: preview } : null);
  onDestroy(() => onPreview(null));
  /** Anything a save would write: shares, and the knobs that may not move one. */
  $: dirty = before && draft ? draftChanges(before, draft).length > 0 : false;
  $: changes = before && draft ? shareChanges(before, draft) : [];
  $: byRing = (ring: number) =>
    (preview?.rows ?? []).filter((r) => r.ring === ring);
  $: ringShare = (ring: number) =>
    preview?.rings.find((r) => r.ring === ring)?.percentage ?? 0;
  // Whoever joins since the read goes last, in the order they came.
  $: {
    const fresh = (preview?.rows ?? [])
      .map((r) => r.id)
      .filter((id) => !order.includes(id));
    if (fresh.length) order = [...order, ...fresh];
  }
  /**
   * Biggest share first as read — the list says who gets what, not rings —
   * and in that order until it is saved: a row does not jump away from the
   * hand typing in it.
   */
  $: rows = [...(preview?.rows ?? [])].sort(
    (a, z) => order.indexOf(a.id) - order.indexOf(z.id),
  );
  /** A typed share landed somewhere else: rings can only say so much. */
  $: snapped = Object.entries(asked).some(([id, want]) => {
    const row = preview?.rows.find((r) => r.id === id);
    return !!row && round1(row.percentage) !== round1(want);
  });
  $: stays = preview ? preview.keep + preview.unplaced : 0;
  /**
   * "Stays here" is a row when something stays, or did when this was read;
   * a pot that keeps nothing sets it under Advanced, not on every page.
   * What would print as 0 is nothing.
   */
  $: keepRow = stays >= 0.05 || (before?.keep ?? 0) > 0;
  /** Shares can be typed when there is more than one, and rings alone decide them. */
  $: typable = steer && rows.length > 1 && (draft?.resourced ?? 0) === 0;

  /** All the split has for a name is the id, whole or made short. */
  const bare = (r: { id: string; name: string }) =>
    !r.name || r.name === r.id || r.name === shortId(r.id);
  // A person the split knows by key alone is shown by the name they
  // published; a pot it knows by id alone — one a proposal would seat, one
  // no map reaches — by what the registry calls it. Proposals are read the
  // same way: what is voted on has a name before anyone votes.
  $: {
    const rows = [
      ...(draft?.recipients ?? []),
      ...(draft?.candidates ?? []),
    ].filter(bare);
    const open = ctx?.open ?? [];
    void learnNames([
      ...rows.filter((r) => r.kind === "person").map((r) => r.id),
      ...open.flatMap((p) => [p.pubkey, ...Object.keys(p.split.people ?? {})]),
    ]);
    void learnPotNames([
      ...rows.filter((r) => r.kind === "holon").map((r) => r.id),
      ...open.flatMap((p) => Object.keys(p.split.zones ?? {})),
    ]);
  }
  $: nameOf = (r: { id: string; name: string }) =>
    !bare(r)
      ? r.name
      : $personNames[r.id.toLowerCase()] ||
        $potNames[r.id] ||
        shortId(r.id) ||
        r.id;
  const round1 = (v: number) => String(Math.round(v * 10) / 10);

  /** Any change but a typed share lets go of the shares typed before it: they no longer mean what they said. */
  const edit = (next: SplitDraft, typed = false) => {
    if (!steer) return;
    if (!typed) asked = {};
    draft = next;
  };
  const kindOf = (r: SplitRecipient) =>
    $index?.byId.get(r.id)?.kind ??
    (r.kind === "person" ? "person" : "project");
  $: linkOf = (id: string) => {
    const n = $index?.byId.get(id);
    return n && id !== holon ? hrefFor(n) : null;
  };

  /**
   * A typed share: the split is refitted, and the field shows what came of
   * it. Nothing is no seat — 0 takes the row off — and more than there is
   * to pass on is not a share: it is said, and nothing moves.
   */
  function typeShare(r: SplitPreviewRow, field: HTMLInputElement) {
    const text = field.value.replace(",", ".").replace("%", "").trim();
    const value = text ? Number(text) : Number.NaN;
    const back = () => (field.value = round1(r.percentage));
    if (!draft || !Number.isFinite(value) || value < 0) return back();
    if (value === 0) {
      take(r);
      showNotice($t("split.zeroRemoved", { name: nameOf(r) }), 5000);
      return;
    }
    const room = 100 - draft.keep;
    if (value > room + 1e-9) {
      showNotice($t("split.tooMuch", { pct: $pctOf(room) }), 5000);
      return back();
    }
    const { [r.id]: _mine, ...others } = asked;
    const next = setShare(draft, r.id, value, others);
    asked = { ...others, [r.id]: value };
    edit(next, true);
    field.value = round1(
      previewDraft(next).rows.find((x) => x.id === r.id)?.percentage ??
        r.percentage,
    );
  }
  /** Take a row off; the shares typed for the others are fitted again without it. */
  function take(r: { id: string }) {
    if (!draft) return;
    const { [r.id]: _gone, ...others } = asked;
    asked = others;
    edit(setShare(draft, r.id, 0, others), true);
  }
  /** What stays: the typed shares stay on record, so the list says where each landed. */
  function typeKeep(field: HTMLInputElement) {
    const value = Number(field.value.replace(",", ".").replace("%", ""));
    if (draft && field.value.trim() && Number.isFinite(value))
      edit(setKeep(draft, value), true);
    field.value = round1(draft?.keep ?? 0);
  }
  function discard() {
    draft = before;
    asked = {};
    order = byShare(before);
    seeing = null;
    error = "";
  }

  // ── Adding ──
  let query = "";
  $: q = query.trim().toLowerCase();
  /** What this sheet added, to show it and to take it back with a tap. */
  let picked: string[] = [];
  let creating = false;
  $: me = ($sessionKeyPub ?? "").toLowerCase();
  // The pots this person runs come first: they are who a builder adds.
  let mine: { id: string; name: string }[] = [];
  let mineFor = "";
  $: if (adding && steer && me && mineFor !== me) {
    mineFor = me;
    void recallStarted().then((list) => (mine = list));
  }
  $: placed = new Set((draft?.recipients ?? []).map((r) => r.id));
  $: known = new Set([
    holon,
    ...placed,
    ...(draft?.candidates ?? []).map((r) => r.id),
  ]);
  const asRow = (
    id: string,
    name: string,
    kind: SplitRecipient["kind"],
  ): SplitRecipient => ({ id, name, kind, ring: 0, federated: true });
  // A link, a key, a Telegram id or a minted holon id, typed or pasted.
  $: pasted = seatableParty(query);
  // A pot above this one is not offered: money would come back round.
  $: above = $index ? holonsAbove($index, holon) : new Set<string>();
  $: yours = mine
    .filter(
      (m) =>
        m.id !== holon &&
        !above.has(m.id) &&
        (!placed.has(m.id) || picked.includes(m.id)) &&
        (!q || m.name.toLowerCase().includes(q) || pasted?.id === m.id),
    )
    .map((m) => asRow(m.id, $index?.byId.get(m.id)?.label ?? m.name, "holon"));
  $: yoursIds = new Set(yours.map((r) => r.id));
  // Who could be placed already (linked pots, the pot's own people) — the
  // person adding is not offered to themselves unless they ask by name.
  $: candidates = (draft?.candidates ?? []).filter(
    (c) =>
      !yoursIds.has(c.id) &&
      !above.has(c.id) &&
      (q
        ? nameOf(c).toLowerCase().includes(q) || pasted?.id === c.id
        : c.id.toLowerCase() !== me),
  );
  // Anyone on the map can be added, not only partners already linked: the
  // link is made when the split applies.
  $: onMap =
    q.length < 2 || !$index
      ? []
      : $index.graph.nodes
          .filter(
            (n) =>
              (n.kind === "fund" ||
                n.kind === "project" ||
                n.kind === "person") &&
              !known.has(n.id) &&
              !yoursIds.has(n.id) &&
              !above.has(n.id) &&
              n.label.toLowerCase().includes(q),
          )
          .slice(0, 20)
          .map((n) =>
            asRow(n.id, n.label, n.kind === "person" ? "person" : "holon"),
          );
  /** Names typed, one or several with commas or lines between. */
  $: names = [
    ...new Set(
      query
        .split(/[,\n]/)
        .map((n) => n.replace(/\s+/g, " ").trim())
        .filter(Boolean),
    ),
  ];
  /** Who is in the split already, by what was pasted or by a name typed whole. */
  $: already = (draft?.recipients ?? []).filter(
    (r) =>
      !picked.includes(r.id) &&
      (pasted?.id === r.id ||
        names.some((n) => n.toLowerCase() === nameOf(r).toLowerCase())),
  );
  /** Asked for, and above this pot (or this pot itself): seating it would loop. */
  $: looped = (() => {
    if (pasted && (pasted.id === holon || above.has(pasted.id)))
      return [pasted.id];
    return [holon, ...above].filter((id) => {
      const label = $index?.byId.get(id)?.label.toLowerCase();
      return !!label && names.some((n) => n.toLowerCase() === label);
    });
  })();
  /** Pasted, and neither a key nor a link to a pot. */
  $: unread = !pasted && names.some(isKeyOrLink);
  $: typed = (() => {
    const p = pasted;
    if (
      !p ||
      p.id === holon ||
      above.has(p.id) ||
      known.has(p.id) ||
      yoursIds.has(p.id) ||
      onMap.some((n) => n.id === p.id)
    )
      return null;
    const certain =
      p.kind === "person" ||
      isHolonId(p.id) ||
      isKeyOrLink(query) ||
      /\/(h|p)\//.test(query) ||
      !!$index?.byId.has(p.id);
    if (!certain) return null;
    const label = $index?.byId.get(p.id)?.label;
    return asRow(p.id, label && label !== p.id ? label : p.id, p.kind);
  })();
  $: if (typed?.kind === "person") void learnNames([typed.id]);
  /** What the one adding calls a person pasted by key, while they have no name of their own. */
  let callName = "";
  let callFor = "";
  $: if ((typed?.id ?? "") !== callFor) {
    callFor = typed?.id ?? "";
    callName = "";
  }
  $: nameless =
    typed?.kind === "person" && /^[0-9a-f]{64}$/.test(typed.id)
      ? !$personNames[typed.id] || !!callName
      : false;
  // Pots on the network the map does not reach: found by name in the registry.
  let network: HolonSearchHit[] = [];
  const find = potFinder((hits) => (network = hits));
  $: find(adding ? query : "");
  // Two pots of one name are told apart by what they are for, or who started them.
  $: void learnNames(network.map((h) => h.by ?? ""));
  $: hintOf = (id: string) => {
    const hit = network.find((h) => h.id === id);
    const by = hit?.by ? $personNames[hit.by] : "";
    return (
      hit?.purpose || (by ? $t("split.startedBy", { name: by }) : shortId(id))
    );
  };
  $: onNetwork = network
    .filter(
      (h) =>
        h.id !== holon &&
        !known.has(h.id) &&
        !yoursIds.has(h.id) &&
        !above.has(h.id) &&
        !onMap.some((n) => n.id === h.id) &&
        typed?.id !== h.id,
    )
    .map((h) => asRow(h.id, h.name, "holon"));
  $: others = [
    ...candidates,
    ...onMap,
    ...onNetwork,
    ...(typed ? [typed] : []),
  ];
  // Picked rows stay on the list while the sheet is open, ticked.
  $: pickedRows = (draft?.recipients ?? []).filter(
    (r) =>
      picked.includes(r.id) &&
      !yoursIds.has(r.id) &&
      !others.some((o) => o.id === r.id),
  );
  /**
   * Names typed to start as new pots here. A key or a link is never a
   * name, and neither is the name of a pot already in this split or above
   * it: a second pot called the same is not what was meant.
   */
  $: fresh =
    pasted && (pasted.kind === "person" || isHolonId(pasted.id) || typed)
      ? []
      : names
          .filter((n) => {
            const low = n.toLowerCase();
            return (
              !isKeyOrLink(n) &&
              !already.some((r) => nameOf(r).toLowerCase() === low) &&
              !looped.some(
                (id) => $index?.byId.get(id)?.label.toLowerCase() === low,
              )
            );
          })
          .slice(0, 12);
  $: canCreate = steer && !!me && fresh.length > 0;

  function toggle(c: SplitRecipient) {
    if (!draft) return;
    if (picked.includes(c.id)) {
      picked = picked.filter((id) => id !== c.id);
      edit(removeRecipient(draft, c.id));
    } else {
      picked = [...picked, c.id];
      edit(addRecipient(draft, { ...c, name: nameOf(c) }));
      if (c.id === typed?.id) query = "";
      callName = "";
    }
  }
  /** Start each name as a pot of its own and add it here, in the same tap. */
  async function create() {
    if (!canCreate || creating) return;
    creating = true;
    error = "";
    const names = fresh;
    try {
      for (const name of names) {
        const id = await start({ name });
        mine = [{ id, name }, ...mine.filter((m) => m.id !== id)];
        picked = [...picked, id];
        if (draft) edit(addRecipient(draft, { id, name, kind: "holon" }));
      }
      query = "";
    } catch (err) {
      error = failure($t("start.failed"), err);
    } finally {
      creating = false;
    }
  }
  /** Closing the sheet with something picked: for a lone admin, adding is saving. */
  async function doneAdding() {
    adding = false;
    query = "";
    const added = picked.length;
    picked = [];
    if (added && steer && admins === 1 && dirty) await save();
  }
  async function seatAsked() {
    const id = seat;
    seat = "";
    // `admins` follows the read that called this.
    await tick();
    const party = id ? seatableParty(id) : null;
    if (!party || !draft || party.id === holon) return;
    if (draft.recipients.some((r) => r.id === party.id)) return;
    // A pot above this one is never added: the money would come back round.
    if (
      party.kind === "holon" &&
      $index &&
      holonsAbove($index, holon).has(party.id)
    ) {
      showNotice($t("split.loop", { name: labelOf(party.id) }), 6000);
      return;
    }
    const label = $index?.byId.get(party.id)?.label;
    edit(
      addRecipient(draft, {
        id: party.id,
        name: label && label !== party.id ? label : party.id,
        kind: party.kind,
      }),
    );
    if (admins === 1) await save();
  }

  let reviewing = false;
  let saving = false;
  /** A save that has not answered for a while: probably offline. */
  let slow = false;
  let error = "";

  // Reactive: a name read after the card was drawn (a pot a proposal would
  // seat, known only by its id until the registry answers) redraws it.
  $: describe = (c: ShareChange): string => {
    if (c.kind === "keep")
      return $t("split.share.keep", {
        from: $pctOf(c.from ?? 0),
        to: $pctOf(c.to ?? 0),
      });
    const name = nameOf(c);
    if (c.from == null)
      return $t("split.share.added", { name, pct: $pctOf(c.to ?? 0) });
    if (c.to == null) return $t("split.share.removed", { name });
    return $t("split.share.moved", {
      name,
      from: $pctOf(c.from),
      to: $pctOf(c.to),
    });
  };
  /** A change in one line, for the save bar and a proposal's card. */
  $: summary = (list: ShareChange[]) =>
    list.length
      ? list
          .slice(0, 2)
          .map((c) => describe(c))
          .join(" · ") +
        (list.length > 2
          ? ` · ${$t("split.share.more", { n: list.length - 2 })}`
          : "")
      : $t("split.share.settings");

  // ── Proposals ──
  $: admins = Math.max(1, ctx?.admins ?? 1);
  const said = (p: SplitProposal) =>
    p.yes.includes(me) ? "yes" : p.no.includes(me) ? "no" : null;
  const isStale = (p: SplitProposal) => !!ctx?.stale.includes(p.id);
  $: proposed = (p: SplitProposal) =>
    before ? summary(shareChanges(before, draftWithSave(before, p.split))) : "";
  function see(p: SplitProposal) {
    if (!before) return;
    if (seeing === p.id) {
      seeing = null;
      draft = before;
      return;
    }
    seeing = p.id;
    draft = draftWithSave(before, p.split);
  }
  let busy = "";
  async function word(p: SplitProposal, verdict: "attest" | "dispute") {
    let reason: string | undefined;
    if (verdict === "dispute") {
      reason = prompt($t("split.proposal.why")) ?? undefined;
      if (reason === undefined) return;
    }
    busy = p.id;
    try {
      const after = await decide(holon, p.id, verdict, reason);
      if (after?.status === "applied") {
        showNotice($t("split.saved"));
        dispatch("saved");
      }
      await read(holon);
    } catch {
      showNotice($t("claim.failed"));
    } finally {
      busy = "";
    }
  }
  async function takeBack(p: SplitProposal) {
    busy = p.id;
    try {
      await withdraw(holon, p.id);
      await read(holon);
    } finally {
      busy = "";
    }
  }
  // While a proposal waits, the other admins' words arrive from elsewhere:
  // look again every few seconds, and take the new split once one applied.
  const WATCH_MS = 8_000;
  let watching: ReturnType<typeof setInterval> | null = null;
  $: waitingOnOthers = state === "ready" && !!ctx?.open.length;
  $: {
    if (waitingOnOthers && !watching)
      watching = setInterval(() => void watch(), WATCH_MS);
    else if (!waitingOnOthers && watching) {
      clearInterval(watching);
      watching = null;
    }
  }
  onDestroy(() => {
    if (watching) clearInterval(watching);
  });
  async function watch() {
    if (saving || busy || document.visibilityState !== "visible") return;
    const id = holon;
    const next = await readProposals(id);
    if (!next || id !== holon) return;
    const moved = next.current !== ctx?.current;
    // The split itself moved and nothing is being edited: read it whole.
    if (moved && !dirty && !seeing) await read(id);
    else ctx = next;
  }

  async function save() {
    if (!draft || saving) return;
    saving = true;
    slow = false;
    error = "";
    const waited = setTimeout(() => (slow = true), 10_000);
    try {
      const p = await propose(holon, draft, note.trim() || undefined);
      reviewing = false;
      note = "";
      if (p?.status === "applied") {
        before = draft;
        asked = {};
        order = byShare(draft);
        showNotice($t("split.saved"));
        dispatch("saved");
      } else {
        showNotice(
          $t("split.proposal.sent", {
            n: Math.max(1, (p?.needed ?? 1) - (p?.yes.length ?? 0)),
          }),
        );
        await read(holon);
      }
    } catch (err) {
      const loop = err as { code?: string; holon?: string };
      error =
        loop?.code === SPLIT_LOOP
          ? $t("split.loop", { name: labelOf(loop.holon ?? "") })
          : /locked/i.test((err as Error)?.message ?? "")
            ? $t("split.lockedError")
            : $t("split.saveFailed");
      // The seat that would loop cannot be saved: it comes off, and it is said.
      const bad = loop?.code === SPLIT_LOOP ? (loop.holon ?? "") : "";
      if (bad && draft && !before?.recipients.some((r) => r.id === bad)) {
        draft = removeRecipient(draft, bad);
        showNotice(error, 6000);
      }
    } finally {
      clearTimeout(waited);
      saving = false;
      slow = false;
    }
  }

  // Leaving with changes nobody saved: say so first.
  $: unsaved = steer && dirty && !seeing && !saving;
  beforeNavigate((nav) => {
    if (!unsaved || nav.willUnload) return;
    if (!confirm($t("split.leave"))) nav.cancel();
  });
  function onUnload(e: BeforeUnloadEvent) {
    if (unsaved) e.preventDefault();
  }
</script>

<svelte:window on:beforeunload={onUnload} />

{#if state === "loading"}
  <p class="muted">{$t("fund.reading")}</p>
{:else if state === "unreadable" || !draft || !preview}
  <p class="notice warn">
    {$t("split.unreadable")}
    <button class="btn quiet small" on:click={() => void read(holon)}
      >{$t("common.retry")}</button
    >
  </p>
{:else}
  {#if !steer}
    <p class="notice">
      {$currentUser ? $t("split.notSteward") : $t("split.signIn")}
    </p>
  {:else if admins > 1}
    <p class="rule muted">
      {$t("split.rule.many", { n: splitQuorum(admins), of: admins })}
    </p>
  {/if}

  {#if ctx?.open.length}
    <section class="props" aria-label={$t("split.proposal.title")}>
      <h2 class="section-title">
        {$t("split.proposal.title")} · {ctx.open.length}
      </h2>
      <ul>
        {#each ctx.open as p (p.id)}
          <li class:on={seeing === p.id}>
            <p class="what">{proposed(p)}</p>
            <div class="ptop">
              <b
                >{$t("split.proposal.votes", {
                  yes: p.yes.length,
                  n: p.needed,
                })}</b
              >
              <span class="by"
                >{p.pubkey === me
                  ? $t("split.proposal.byYou")
                  : $t("split.proposal.by", {
                      name: nameOf({ id: p.pubkey, name: p.pubkey }),
                    })}</span
              >
              {#if p.no.length}<span class="no"
                  >{$t("split.proposal.noes", { n: p.no.length })}</span
                >{/if}
              {#if said(p) && p.pubkey !== me}<span class="ok"
                  ><Icon name="check" />{said(p) === "yes"
                    ? $t("split.proposal.youYes")
                    : $t("split.proposal.youNo")}</span
                >{/if}
              {#if isStale(p)}<span class="stale"
                  >{$t("split.proposal.stale")}</span
                >{:else if p.status === "passed"}<span class="ok"
                  >{$t("split.proposal.passed")}</span
                >{/if}
            </div>
            {#if p.note}<p class="pnote">{p.note}</p>{/if}
            {#each Object.values(p.reasons) as r}<p class="pnote why">
                “{r}”
              </p>{/each}
            <div class="pacts">
              <button class="btn quiet" on:click={() => see(p)}
                >{seeing === p.id
                  ? $t("split.proposal.unsee")
                  : $t("split.proposal.see")}</button
              >
              {#if steer && !isStale(p) && p.status === "pending" && said(p) !== "yes"}
                <button
                  class="btn"
                  disabled={busy === p.id}
                  on:click={() => word(p, "attest")}
                  >{$t("split.proposal.yes")}</button
                >
              {/if}
              {#if steer && !isStale(p) && p.status === "pending" && said(p) !== "no" && p.pubkey !== me}
                <button
                  class="btn quiet"
                  disabled={busy === p.id}
                  on:click={() => word(p, "dispute")}
                  >{$t("split.proposal.no")}</button
                >
              {/if}
              {#if p.pubkey === me}
                <button
                  class="btn quiet"
                  disabled={busy === p.id}
                  on:click={() => takeBack(p)}
                  >{$t("split.proposal.withdraw")}</button
                >
              {/if}
            </div>
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if rows.length}
    <div
      class="bar"
      role="img"
      aria-label={$t("split.barLabel", {
        keep: $pctOf(stays),
        out: $pctOf(preview.passed),
      })}
    >
      {#each rows as r, i (r.id)}
        <span
          class="seg"
          style="flex:{r.percentage};opacity:{Math.max(0.35, 1 - i * 0.12)}"
        ></span>
      {/each}
      {#if stays >= 0.05}
        <span class="seg keep" style="flex:{stays}"></span>
      {/if}
    </div>
    <ul class="rows">
      {#each rows as r (r.id)}
        {@const href = linkOf(r.id)}
        <li>
          <span class="who">
            {#if href}
              <a class="name" {href}>{nameOf(r)}</a>
            {:else}
              <b class="name">{nameOf(r)}</b>
            {/if}
            <span class="meta">
              <KindChip kind={kindOf(r)} />
              {#if !before?.recipients.some((x) => x.id === r.id)}
                <i class="new">{$t("split.new")}</i>
              {/if}
              {#if !r.federated}
                <i class="flag">{$t("split.notLinked")}</i>
              {/if}
              {#if asked[r.id] != null && round1(asked[r.id]) !== round1(r.percentage)}
                <i class="typed"
                  >{$t("split.typed", { pct: round1(asked[r.id]) })}</i
                >
              {/if}
            </span>
          </span>
          {#if typable}
            <label class="share">
              <span class="sr-only"
                >{$t("split.shareOf", { name: nameOf(r) })}</span
              >
              <input
                inputmode="decimal"
                autocomplete="off"
                value={round1(r.percentage)}
                on:focus={(e) => e.currentTarget.select()}
                on:change={(e) => typeShare(r, e.currentTarget)}
              /><i>%</i>
            </label>
          {:else}
            <span class="n">{$pctOf(r.percentage)}</span>
          {/if}
          {#if steer}
            <button
              class="x"
              aria-label={$t("split.remove", { name: nameOf(r) })}
              on:click={() => take(r)}><Icon name="close" /></button
            >
          {/if}
        </li>
      {/each}
      {#if keepRow}
        <li class="stays">
          <span class="who">
            <b class="name">{$t("split.staysHere")}</b>
            {#if draft.locked}
              <span class="meta">{$t("split.keepLocked")}</span>
            {/if}
          </span>
          {#if steer && !draft.locked}
            <label class="share">
              <span class="sr-only">{$t("split.staysHere")}</span>
              <input
                inputmode="decimal"
                autocomplete="off"
                value={round1(draft.keep)}
                on:focus={(e) => e.currentTarget.select()}
                on:change={(e) => typeKeep(e.currentTarget)}
              /><i>%</i>
            </label>
            <span class="x" aria-hidden="true"></span>
          {:else}
            <span class="n">{$pctOf(stays)}</span>
          {/if}
        </li>
      {/if}
    </ul>
    {#if snapped}
      <p class="muted hint">{$t("split.snapped")}</p>
    {/if}
  {:else}
    <p class="muted empty">
      {steer ? $t("split.nobodySteer") : $t("split.nobody")}
    </p>
  {/if}

  {#if steer}
    <button
      class="btn wide add"
      class:quiet={rows.length > 0}
      on:click={() => (adding = true)}
      ><Icon name="plus" />{$t("split.add")}</button
    >

    {#if rows.length}
      <details
        class="advanced"
        on:toggle={(e) => {
          // Opened under the save bar: bring its first controls clear of it.
          if (e.currentTarget.open && dirty)
            e.currentTarget.scrollIntoView({ block: "start" });
        }}
      >
        <summary
          ><Icon name="sliders" />{$t("split.advanced")}<span class="chev"
            ><Icon name="chevron-down" /></span
          ></summary
        >
        <p class="muted hint">{$t("split.advancedLead")}</p>
        <section class="knobs">
          {#if !keepRow && !draft.locked}
            <div class="knob keep">
              <label class="k" for="keep-here">{$t("split.staysHere")}</label>
              <span class="share">
                <input
                  id="keep-here"
                  inputmode="decimal"
                  autocomplete="off"
                  value={round1(draft.keep)}
                  on:focus={(e) => e.currentTarget.select()}
                  on:change={(e) => typeKeep(e.currentTarget)}
                /><i>%</i>
              </span>
              <small>{$t("split.staysHint")}</small>
            </div>
          {/if}
          <div class="knob">
            <span class="k">{$t("split.rings")}<b>{draft.nzones}</b></span>
            <div class="stepper">
              <button
                aria-label={$t("split.fewerRings")}
                disabled={draft.nzones <= 1}
                on:click={() => edit(setRingCount(draft!, draft!.nzones - 1))}
                ><Icon name="minus" /></button
              >
              <button
                aria-label={$t("split.moreRings")}
                disabled={draft.nzones >= MAX_SPLIT_RINGS}
                on:click={() => edit(setRingCount(draft!, draft!.nzones + 1))}
                ><Icon name="plus" /></button
              >
            </div>
          </div>

          {#if draft.nzones > 1}
            <label class="knob">
              <span class="k">{$t("split.slope")}<b>{draft.steepness}</b></span>
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                value={draft.steepness}
                on:input={(e) =>
                  edit(setSteepness(draft!, Number(e.currentTarget.value)))}
              />
              <small>{$t("split.slopeHint")}</small>
            </label>
          {/if}

          <label class="knob">
            <span class="k"
              >{$t("split.resourced")}<b>{draft.resourced}%</b></span
            >
            <input
              type="range"
              min="0"
              max="100"
              step="5"
              value={draft.resourced}
              on:input={(e) =>
                edit(setResourced(draft!, Number(e.currentTarget.value)))}
            />
            <small>{$t("split.resourcedHint")}</small>
          </label>
        </section>

        {#each Array.from({ length: draft.nzones }, (_, i) => i + 1) as ring (ring)}
          {@const onRing = byRing(ring)}
          <h3 class="section-title">
            {$t("split.ring", { n: ring })} · {$pctOf(ringShare(ring))}
          </h3>
          {#if onRing.length}
            <ul class="rows">
              {#each onRing as r (r.id)}
                <li>
                  <span class="who"><b class="name">{nameOf(r)}</b></span>
                  <span class="n">{$pctOf(r.percentage)}</span>
                  <span class="move">
                    <button
                      aria-label={$t("split.moveIn", { name: nameOf(r) })}
                      disabled={ring <= 1}
                      on:click={() => edit(setRing(draft!, r.id, ring - 1))}
                      ><Icon name="plus" /></button
                    >
                    <button
                      aria-label={$t("split.moveOut", { name: nameOf(r) })}
                      disabled={ring >= draft.nzones}
                      on:click={() => edit(setRing(draft!, r.id, ring + 1))}
                      ><Icon name="minus" /></button
                    >
                  </span>
                </li>
              {/each}
            </ul>
          {:else}
            <p class="muted empty">{$t("split.ringEmpty")}</p>
          {/if}
        {/each}
      </details>
    {/if}

    {#if dirty && !seeing}
      <div class="save unsaved-bar">
        <p class="sum">{summary(changes)}</p>
        {#if error}<p class="notice warn" role="alert">{error}</p>{/if}
        {#if slow}<p class="notice" role="status">{$t("split.slow")}</p>{/if}
        <div class="row">
          <button class="btn quiet" on:click={discard} disabled={saving}
            >{$t("split.discard")}</button
          >
          <button
            class="btn grow"
            disabled={saving}
            on:click={() => (admins > 1 ? (reviewing = true) : void save())}
          >
            {saving
              ? $t("split.saving")
              : admins > 1
                ? $t("split.proposal.send")
                : $t("split.save")}
          </button>
        </div>
      </div>
    {/if}
  {/if}
{/if}

{#if adding && draft}
  <BottomSheet title={$t("split.add")} on:close={doneAdding}>
    <form on:submit|preventDefault={create}>
      <label class="sr-only" for="find-recipient">{$t("split.addField")}</label>
      <!-- svelte-ignore a11y_autofocus -->
      <input
        id="find-recipient"
        class="text"
        bind:value={query}
        placeholder={$t("split.addField")}
        autocomplete="off"
        autocapitalize="words"
        enterkeyhint="done"
        autofocus
      />
      {#if canCreate}
        <button class="create" type="submit" disabled={creating}>
          <span class="plus"><Icon name="plus" /></span>
          <span class="who">
            <b
              >{creating
                ? $t("start.starting")
                : fresh.length > 1
                  ? $t("split.createMany", { n: fresh.length })
                  : $t("split.createOne", { name: fresh[0] })}</b
            >
            <span class="meta"
              >{fresh.length > 1
                ? fresh.join(", ")
                : $t("split.createHint")}</span
            >
          </span>
        </button>
      {/if}
    </form>
    {#if error}<p class="notice warn" role="alert">{error}</p>{/if}
    {#each already as r (r.id)}
      <p class="notice">{$t("split.already", { name: nameOf(r) })}</p>
    {/each}
    {#each looped as id (id)}
      <p class="notice warn">
        {id === holon
          ? $t("split.self")
          : $t("split.loop", { name: labelOf(id) })}
      </p>
    {/each}
    {#if unread}
      <p class="notice warn">{$t("split.badPaste")}</p>
    {/if}
    {#if nameless && typed}
      <label class="call">
        <span>{$t("split.callThem")}</span>
        <input
          class="text"
          bind:value={callName}
          on:input={() => nameLocally(typed?.id ?? "", callName)}
          maxlength="60"
          autocomplete="off"
          autocapitalize="words"
        />
        <small>{$t("split.callHint")}</small>
      </label>
    {/if}

    {#each [{ title: $t("split.added"), list: pickedRows, yours: true }, { title: $t("split.yours"), list: yours, yours: true }, { title: $t("split.others"), list: others, yours: false }] as group (group.title)}
      {#if group.list.length}
        <h3 class="section-title">{group.title}</h3>
        <ul class="rows sheet-rows">
          {#each group.list.slice(0, 60) as c (c.id)}
            {@const on = picked.includes(c.id)}
            <li>
              <button
                class="cand"
                class:on
                aria-pressed={on}
                on:click={() => toggle(c)}
              >
                <span class="who">
                  <b class="name">{nameOf(c)}</b>
                  <span class="meta"
                    ><KindChip
                      kind={kindOf(c)}
                    />{#if !group.yours && c.kind === "holon" && !$index?.byId.has(c.id)}<i
                        class="netid">{hintOf(c.id)}</i
                      >{/if}</span
                  >
                </span>
                <span class="tick"><Icon name={on ? "check" : "plus"} /></span>
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    {/each}
    {#if already.length || looped.length || unread}
      <!-- Said above. -->
    {:else if !yours.length && !others.length && !pickedRows.length && !canCreate}
      <p class="muted empty">
        {q ? $t("split.noMatch") : $t("split.noCandidates")}
      </p>
    {:else if !q && !others.length}
      <p class="muted hint">{$t("split.addLead")}</p>
    {/if}

    <div class="done">
      <button class="btn wide" on:click={doneAdding} disabled={creating}
        >{picked.length
          ? admins > 1
            ? $t("split.addDoneN", { n: picked.length })
            : $t("split.addSaveN", { n: picked.length })
          : $t("split.addDone")}</button
      >
    </div>
  </BottomSheet>
{/if}

{#if reviewing}
  <BottomSheet
    title={$t("split.reviewTitle")}
    on:close={() => (reviewing = false)}
  >
    <ul class="changes">
      {#each changes as c, i (i)}
        <li>{describe(c)}</li>
      {:else}
        <li>{$t("split.share.settings")}</li>
      {/each}
    </ul>
    <label class="field">
      <span class="muted small-print">{$t("split.proposal.note")}</span>
      <textarea class="text" rows="2" maxlength="500" bind:value={note}
      ></textarea>
    </label>
    <p class="muted small-print">
      {$t("split.proposal.lead", {
        n: splitQuorum(admins),
        of: admins,
      })}
      {$t("split.takesEffect")}
    </p>
    {#if error}<p class="notice warn" role="alert">{error}</p>{/if}
    {#if slow}<p class="notice" role="status">{$t("split.slow")}</p>{/if}
    <div class="row">
      <button
        class="btn quiet"
        on:click={() => (reviewing = false)}
        disabled={saving}>{$t("nav.back")}</button
      >
      <button class="btn grow" on:click={save} disabled={saving}
        >{saving ? $t("split.saving") : $t("split.proposal.send")}</button
      >
    </div>
  </BottomSheet>
{/if}

<style>
  .bar {
    display: flex;
    height: 14px;
    border-radius: 999px;
    overflow: hidden;
    background: var(--line);
    margin: 4px 0 12px;
  }
  .seg {
    background: var(--teal);
    min-width: 2px;
  }
  .seg + .seg {
    border-left: 2px solid var(--card);
  }
  .seg.keep {
    background: var(--kind-person, var(--ink-soft));
  }
  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    overflow: hidden;
  }
  .rows li {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 64px;
    padding: 8px 6px 8px 16px;
  }
  .rows li + li {
    border-top: 1px solid var(--line);
  }
  .rows li.stays {
    background: color-mix(in srgb, var(--paper) 60%, var(--card));
  }
  .who {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    text-align: left;
  }
  .name {
    font-weight: 600;
    color: var(--ink);
    text-decoration: none;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  a.name {
    /* A finger-tall target on a one-line name. */
    padding: 6px 0;
    margin: -6px 0;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 8px;
    font-size: 0.8rem;
    color: var(--muted);
  }
  .flag,
  .new {
    font-style: normal;
    font-size: 0.74rem;
    font-weight: 700;
  }
  .flag {
    color: var(--caution);
  }
  .new {
    color: var(--teal-ink);
  }
  .n {
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    padding-right: 10px;
  }
  .share {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 44px;
    padding: 0 10px 0 4px;
    border-radius: 12px;
    border: 1.5px solid var(--line);
    background: var(--paper);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .share:focus-within {
    border-color: var(--teal);
  }
  .share input {
    width: 3.4em;
    height: 100%;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--ink);
    font: inherit;
    font-size: 16px;
    font-weight: 700;
    text-align: right;
  }
  .share i {
    font-style: normal;
    color: var(--muted);
  }
  .x {
    flex: 0 0 auto;
    width: 40px;
    height: 44px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 1.05rem;
    color: var(--muted);
    border-radius: 12px;
  }
  .empty,
  .hint {
    font-size: 0.9rem;
    padding: 4px 2px;
  }
  .hint {
    margin-top: 8px;
    font-size: 0.82rem;
  }
  .wide {
    width: 100%;
  }
  .add {
    margin-top: 12px;
  }
  .advanced {
    margin-top: 10px;
    scroll-margin-top: 72px;
  }
  .advanced summary {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    list-style: none;
    cursor: pointer;
    font-weight: 700;
    font-size: 0.9rem;
    color: var(--ink-soft);
  }
  .advanced summary::-webkit-details-marker {
    display: none;
  }
  .chev {
    display: inline-flex;
    transition: transform 0.15s;
  }
  .advanced[open] .chev {
    transform: rotate(180deg);
  }
  .knobs {
    display: grid;
    gap: 16px;
    margin-top: 6px;
    padding: 16px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius);
  }
  .knob {
    display: grid;
    gap: 6px;
  }
  .k {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    font-weight: 600;
  }
  .k b {
    font-variant-numeric: tabular-nums;
  }
  .knob small {
    font-size: 0.8rem;
    color: var(--muted);
  }
  input[type="range"] {
    width: 100%;
    height: 44px;
    accent-color: var(--teal);
  }
  .stepper,
  .move {
    display: inline-flex;
    gap: 6px;
  }
  .stepper button,
  .move button {
    width: 44px;
    height: 44px;
    border-radius: 12px;
    border: 1.5px solid var(--line);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 1.1rem;
    color: var(--ink);
    background: var(--card);
  }
  .stepper button:disabled,
  .move button:disabled {
    opacity: 0.35;
  }
  .save {
    /* The dock steps aside while this is up (BottomNav): it sits where a thumb is. */
    position: sticky;
    bottom: var(--split-save-bottom, calc(env(safe-area-inset-bottom) + 12px));
    z-index: 5;
    display: grid;
    gap: 8px;
    margin-top: 14px;
    padding: 12px;
    border-radius: var(--radius);
    border: 1px solid var(--line);
    background: var(--card);
    box-shadow: var(--shadow-soft);
  }
  .sum {
    font-size: 0.86rem;
    font-weight: 600;
    color: var(--ink-soft);
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .text {
    width: 100%;
    min-height: var(--tap);
    margin: 0 0 10px;
    padding: 0 14px;
    border-radius: 12px;
    border: 1.5px solid var(--line);
    background: var(--paper);
    color: var(--ink);
    font: inherit;
    font-size: 16px;
  }
  textarea.text {
    padding: 10px 14px;
  }
  .call {
    display: grid;
    gap: 4px;
    margin-top: 2px;
    font-size: 0.82rem;
    font-weight: 700;
    color: var(--ink-soft);
  }
  .call .text {
    margin: 0;
    font-weight: 400;
  }
  .call small {
    font-weight: 400;
    color: var(--muted);
  }
  .create,
  .cand {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 60px;
    padding: 8px 14px;
    font: inherit;
    color: var(--ink);
  }
  .create {
    border-radius: var(--radius);
    background: var(--teal-wash);
    border: 1.5px dashed color-mix(in srgb, var(--teal) 55%, transparent);
  }
  .create:disabled {
    opacity: 0.6;
  }
  .plus,
  .tick {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border-radius: 999px;
    font-size: 1rem;
  }
  .plus {
    background: var(--teal);
    color: var(--on-teal);
  }
  .tick {
    border: 1.5px solid var(--line);
    color: var(--teal-ink);
  }
  .cand.on .tick {
    background: var(--teal);
    border-color: var(--teal);
    color: var(--on-teal);
  }
  .sheet-rows li {
    padding: 0;
  }
  .netid {
    font-style: normal;
    font-size: 0.74rem;
    color: var(--muted);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .typed {
    font-style: normal;
    font-size: 0.74rem;
    font-weight: 700;
    color: var(--caution);
  }
  .knob.keep {
    grid-template-columns: 1fr auto;
    align-items: center;
  }
  .knob.keep small {
    grid-column: 1 / -1;
  }
  .done {
    position: sticky;
    bottom: 0;
    padding: 12px 0 2px;
    margin-top: 12px;
    background: linear-gradient(transparent, var(--card) 30%);
  }
  .changes {
    margin: 0;
    padding-left: 20px;
    display: grid;
    gap: 6px;
  }
  .rule {
    font-size: 0.82rem;
    margin: 0 0 8px;
  }
  .props {
    margin-bottom: 14px;
  }
  .props .section-title {
    margin-top: 8px;
  }
  .props ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .props li {
    border: 1px solid var(--line);
    border-radius: 14px;
    padding: 10px 12px;
    display: grid;
    gap: 6px;
  }
  .props li.on {
    border-color: var(--teal);
    background: var(--teal-wash);
  }
  .what {
    font-weight: 600;
    font-size: 0.92rem;
  }
  .ptop {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 10px;
    align-items: baseline;
    font-size: 0.86rem;
  }
  .by {
    color: var(--muted);
  }
  .no,
  .stale {
    color: var(--caution, #b5651d);
    font-weight: 700;
    font-size: 0.8rem;
  }
  .ok {
    color: var(--teal-ink);
    font-weight: 700;
    font-size: 0.8rem;
  }
  .pnote {
    margin: 0;
    font-size: 0.86rem;
    color: var(--ink-soft);
  }
  .pnote.why {
    font-style: italic;
  }
  .pacts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .pacts .btn {
    min-height: 40px;
    padding: 0 14px;
    font-size: 0.86rem;
  }
  .field {
    display: grid;
    gap: 4px;
    margin-top: 10px;
  }
  .small-print {
    font-size: 0.84rem;
    margin-top: 12px;
  }
  .row {
    display: flex;
    gap: 10px;
  }
  .grow {
    flex: 1 1 auto;
  }
</style>
