<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  import { publicOrigin } from "$lib/native/api";
  import Icon from "$lib/components/Icon.svelte";
  // The zoomed-forward detail card for a tapped post-it / library thing.
  //
  // A task or event is edited where it is read: title and description are
  // live text (InlineText), the people are chip rosters with a multi-pick
  // "+", the steps a list that grows from the card — every change saves
  // itself. Schedule, kind, cadence, category and location sit behind one
  // "Details" drawer, and the decisions (join, appreciate, done; then chat,
  // board, link, lock, delete) live in the card's pinned footer. A library
  // thing keeps its small edit form. Writes go through identity-aware
  // helpers; the meaning of borrowing lives in @holons/core/library.
  import Modal from "./Modal.svelte";
  import Confetti from "./Confetti.svelte";
  import { onDestroy, onMount } from "svelte";
  import { get } from "svelte/store";
  import {
    selection,
    closeDetail,
    holonId,
    holonName,
    rawQuests,
    rawLibrary,
    completionRequest,
    editOnOpen,
    partnerNames,
    names,
    showNotice,
    minute,
    standing,
  } from "$lib/stores";
  import { may, questWriteTarget } from "@holons/core/holosphere";
  import { holonColors } from "$lib/palette";
  import { selectionCardUrl } from "$lib/cardlink";
  import { requestSwitch, segmentFor } from "$lib/dock";
  import { isLoggedIn, currentUser, loginOpen, borrowActor } from "$lib/auth";
  import { getWriter, getLibraryDb, getHolosphere } from "$lib/holosphere";
  import { HIDDEN_LENS, buildHiddenEntry } from "@holons/core/hidden";
  import { getFederationSnapshot } from "@holons/core/federation";
  import { privacyOfHolon, type Audience } from "@holons/core/privacy";
  import AudienceEditor from "./AudienceEditor.svelte";
  import {
    acceptedIn,
    refreshQuestMessages,
    toggleJoin,
    toggleAppreciate,
  } from "$lib/membership";
  import { nameFor } from "$lib/names";
  import { askBlock, askReport, authorOf } from "$lib/moderation";
  import {
    checkComplete,
    checkOccurrenceComplete,
    recordCompletion,
    recordOccurrenceCompletion,
  } from "$lib/complete";
  import {
    noteColor,
    personName,
    toPeople,
    sourceRef,
    deleteRef,
    isHologram,
    sourceGlow,
    sourceHolonId,
    sourceLabel,
    holoSeed,
    PRIORITY_KEYS,
  } from "$lib/data";
  import { linkify } from "$lib/linkify";
  import { openBoard } from "$lib/taskchat";
  import TaskChat from "./TaskChat.svelte";
  import { pictureUrl } from "$lib/native/api";
  import { avatarUrl, avatarInitial, hideImg, showImg } from "./Avatars.svelte";
  import {
    bookItem,
    returnItem,
    updateBookingDates,
    actorMatchesBooking,
    recordBorrowAccounting,
    recordReturnAccounting,
    findOverlappingBooking,
    bookingBound,
    bookingOriginLabel,
    bookingStatus,
    getDisplayBookings,
    isBookingPast,
    isTimedBooking,
    returnableBooking,
    timeOf,
    dayKey,
    getItemIcon,
    getTypeDisplayName,
    LIBRARY_TYPES,
    type LibraryItem,
  } from "@holons/core/library";
  import {
    QUEST_FREQUENCIES,
    applyBreakdownProposal,
    buildScheduleFields,
    hostsOf,
    isAgendaQuest,
    isOccurrenceCompleted,
    isQuestSettled,
    isRecurring,
    questFrequency,
    questCreatedAt,
    questKind,
    questSchedule,
    scheduleToFields,
    setParticipants,
    setQuestFrequency,
    setQuestKind,
    shiftSchedule,
    stepsOf,
    toggleOccurrenceCompleted,
    boardUrlOf,
    taskRef,
    type ApplyBreakdownResult,
    type BreakdownStep,
    type Quest,
    type QuestFrequency,
    type QuestParticipant,
    type SwitchableKind,
  } from "@holons/core/tasks";
  import PeoplePicker from "./PeoplePicker.svelte";
  import InlineText from "./InlineText.svelte";
  import ProposalVote from "./ProposalVote.svelte";
  import { breakdownAvailable, requestBreakdownProposal } from "$lib/breakdown";
  import { t, locale, type MessageKey } from "$lib/i18n";
  import { createAutosave } from "$lib/autosave";
  import SaveState from "./SaveState.svelte";
  import { TASK_PRIORITIES, taskPriority } from "@holons/core/tasks";
  import type { TaskPriority } from "@holons/core/tasks";

  // Read the quest fresh from Holosphere before a membership mutation, so the
  // participate-XOR-appreciate toggle is applied to current data (the modal's
  // `sel.quest` is a snapshot, and the local subscription can lag a write).
  async function freshQuest(q: Quest): Promise<Quest> {
    const hid = $holonId;
    if (q.id != null && hid) {
      try {
        const hs = await getHolosphere();
        const fresh = (await hs.get(hid, "quests", String(q.id))) as
          | Quest
          | null
          | undefined;
        if (fresh) return fresh;
      } catch {
        /* fall through to the local copy */
      }
    }
    const id = String(q.id ?? q.title);
    return get(rawQuests).find((x) => String(x.id ?? x.title) === id) ?? q;
  }

  $: sel = $selection;
  $: isThing = sel?.kind === "thing";
  $: quest = sel && sel.kind !== "thing" ? sel.quest : null;
  // A locally-built draft (e.g. long-press on the calendar) not yet written to
  // Holosphere: Cancel discards it and Save needs a title before it can land.
  $: isNew = !!(sel && sel.kind !== "thing" && sel.isNew);
  // "Added {date} · by {name}": core reads the stamp (ISO or legacy epoch);
  // the name follows the resolver as it learns it.
  const ADDED_DAY: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "short",
    year: "numeric",
  };
  $: createdAt = quest ? questCreatedAt(quest) : null;
  // `$names` is read so the line re-renders as the resolver learns names.
  $: initiatorName =
    $names && quest?.initiator ? personName(quest.initiator) : "";
  $: item = sel && sel.kind === "thing" ? sel.item : null;
  // Report / block: anyone may flag a card someone else wrote, and block its
  // author for themselves ($lib/moderation, core owns the meaning).
  $: modRecord = quest ?? item;
  $: modAuthor = modRecord ? authorOf(modRecord) : null;
  $: modMine =
    !!$currentUser &&
    !!modAuthor &&
    modAuthor === String($currentUser.id).toLowerCase();
  $: canModerate = !!modRecord && !isNew && !!$holonId && !modMine;
  /** The author as the card names them, else as the kiosk knows them. */
  function authorName(): string | undefined {
    const rec = modRecord as {
      initiator?: {
        username?: string;
        firstName?: string;
        first_name?: string;
      };
      createdByUsername?: string;
    } | null;
    return (
      rec?.initiator?.firstName ??
      rec?.initiator?.first_name ??
      rec?.initiator?.username ??
      rec?.createdByUsername ??
      (modAuthor ? nameFor(modAuthor) : undefined)
    );
  }
  function reportCard(): void {
    if (!modRecord || !$holonId) return;
    const rec = modRecord as { title?: unknown; name?: unknown };
    askReport({
      record: modRecord,
      holon: $holonId,
      lens: quest ? "quests" : "library",
      title: String(rec.title ?? rec.name ?? ""),
      author: modAuthor,
      authorName: authorName(),
    });
  }
  function blockAuthor(): void {
    if (modAuthor) askBlock(modAuthor, authorName());
  }
  $: tint = isThing ? "var(--card)" : noteColor(quest?.category);

  // ── Recurrence ────────────────────────────────────────────────────────────
  // Core owns what repeating means (@holons/core/tasks recurrence): the card
  // only says which cadence, and — when it was opened from one occurrence on
  // the calendar — shows THAT date and ticks off just that occurrence. The
  // series itself is never completed from here: it keeps going.
  $: frequency = questFrequency(quest);
  $: occurrenceWhen =
    sel && sel.kind !== "thing" && isRecurring(sel.quest)
      ? sel.occurrence
      : undefined;
  $: occurrenceDone =
    !!occurrenceWhen && isOccurrenceCompleted(quest, occurrenceWhen);
  const freqLabel = (f: QuestFrequency | null): string =>
    f ? $t(`detail.freq.${f}` as MessageKey) : $t("detail.freqNever");

  // A hologram opens as a hologram: the zoomed card keeps the projection
  // style in the source holon's hue, and any foreign record (hologram or
  // federated) names where it came from next to its category.
  // `picture` isn't in the LibraryItem interface (nothing writes one yet) but
  // the record is open-ended, so read it through the index signature.
  $: itemPicture = (item?.picture as string | undefined) || null;

  // Tap the hero to see the whole photo: the card crops to a banner, and a
  // task photographed in portrait (the usual, it comes from a phone) is mostly
  // outside that band. The lightbox rides above the modal and takes Escape
  // first, so one press backs out of the photo rather than the whole card.
  let lightbox: { src: string; alt: string } | null = null;
  function openLightbox(src: string | null | undefined, alt: string): void {
    if (src) lightbox = { src: pictureUrl(src), alt };
  }
  function onLightboxKey(e: KeyboardEvent): void {
    if (!lightbox || e.key !== "Escape") return;
    e.stopPropagation(); // …before Modal's window handler closes the card too
    lightbox = null;
  }
  $: rec = isThing ? item : quest;
  $: holo = isHologram(rec);
  $: srcGlow = sourceGlow(rec, $holonColors);
  $: srcName = sourceLabel(rec, $partnerNames);

  /**
   * The source chip travels to the holon this card came from — after the
   * person confirms (SwitchConfirm closes this card, then the board closes
   * into its circle and the source's opens).
   */
  function jumpToSource(): void {
    const id = sourceHolonId(rec);
    if (id) requestSwitch(id, { name: srcName, from: $holonId });
  }
  $: seed = holo ? holoSeed(String(rec?.id ?? rec?.title ?? "")) : undefined;

  // Existing categories across all quests, for the edit-form dropdown. Sorted
  // and de-duped; the field stays a free-text input so a new one can be typed.
  $: categoryOptions = [
    ...new Set(
      $rawQuests
        .map((q) => (q.category ?? "").trim())
        .filter((c) => c.length > 0),
    ),
  ].sort((a, b) => a.localeCompare(b));

  // Edit mode lives only while its card is on screen: closing the modal or
  // switching to another record discards the form (runs before the
  // edit-on-open hook below, which may then re-enter editing for the new card).
  let selKey: string | null = null;
  $: {
    const k = !sel
      ? null
      : sel.kind === "thing"
        ? `thing:${sel.item.id}`
        : `quest:${sel.quest.id ?? sel.quest.title}@${sel.occurrence ?? ""}`;
    if (k !== selKey) {
      selKey = k;
      // Whatever the form still holds lands before it goes away.
      if (editing || editSel) void autosave.flush();
      editing = false;
      editSel = null;
      detailsOpen = false;
      booking = false;
      message = "";
      newStepTitle = "";
      lightbox = null; // a new card means a new photo
      cancelBreakdown();
      // A task's form is the card itself, so it is loaded with the card.
      if (sel && sel.kind !== "thing") loadForm(sel);
    }
  }

  // Opened via a pen button → the details drawer is already open.
  $: if ($selection && $selection.kind !== "thing" && $editOnOpen) {
    editOnOpen.set(false);
    detailsOpen = true;
  }

  // Whether this card can be edited where it stands: a signed-in person on
  // a stored card. A draft is edited the same way but waits for Create.
  $: canEdit = quest != null && $isLoggedIn;
  // The details drawer: schedule, kind, cadence, category, location.
  let detailsOpen = false;

  // Whether the logged-in user is already a participant of this quest.
  $: amParticipant =
    quest != null &&
    $currentUser != null &&
    Array.isArray(quest.participants) &&
    quest.participants.some(
      (p: any) => String(p?.id) === String($currentUser?.id),
    );

  // Participants as display people (id + friendly name) for the chips below.
  $: people = toPeople(quest?.participants);
  // The hosts an event names — they get the credit; empty when nobody is
  // named, and for anything that is not an event.
  $: hostPeople = toPeople(hostsOf(quest));

  // Whether the logged-in user has already appreciated this quest.
  $: appreciationCount = Array.isArray(quest?.appreciation)
    ? quest!.appreciation.length
    : 0;
  $: amAppreciating =
    quest != null &&
    $currentUser != null &&
    Array.isArray(quest.appreciation) &&
    quest.appreciation.some(
      (a: any) => String(a?.id) === String($currentUser?.id),
    );

  let editing = false;
  let saving = false;
  let message = "";

  // --- AI breakdown: decompose this task into steps wired as dependencies ---
  // Mirrors the web dashboard's TaskModal flow, but the LLM call runs directly
  // from the browser with this device's OpenAI key (see $lib/breakdown). The
  // proposal lands in `breakdownSteps` as an editable draft; the materialized
  // preview (ids, wiring, warnings) is rebuilt by @holons/core on every edit.
  let breakingDown = false;
  let breakdownSteps: BreakdownStep[] | null = null;
  let breakdownReasoning = "";
  let breakdownInfo = "";
  let breakdownPreview: ApplyBreakdownResult | null = null;
  let newStepTitle = "";

  // Whether ANY breakdown transport is configured — a device key, or the
  // deploy's serverless function (probed once; see $lib/breakdown).
  let aiAvailable = false;
  onMount(() => {
    breakdownAvailable().then((v) => (aiAvailable = v));
  });

  // Only the kiosk's own tasks can be broken down: the new steps are written to
  // this holon's graph, so a federated/hologram quest (owned elsewhere) is out.
  $: canBreakdown =
    quest != null &&
    !isNew &&
    aiAvailable &&
    !sourceRef(quest, String(quest.id ?? quest.title));

  /**
   * Local (non-federated) quests only — every id the proposal may reference
   * (reuse, dependencies, the cycle gate) must live in this holon's own graph.
   */
  function localQuests(): Quest[] {
    return get(rawQuests).filter((q) => !sourceRef(q, String(q.id ?? q.title)));
  }

  function breakdownInitiator() {
    const u = $currentUser;
    if (!u) return undefined; // core falls back to the parent's initiator
    return {
      id: String(u.id),
      username: u.username || "Telegram User",
      firstName: u.first_name || "",
      lastName: u.last_name || "",
    };
  }

  /** Rebuild the materialized preview (wiring, ids, warnings) from the draft. */
  function rebuildBreakdownPreview() {
    if (!quest || !breakdownSteps || breakdownSteps.length === 0) {
      breakdownPreview = null;
      return;
    }
    try {
      breakdownPreview = applyBreakdownProposal({
        proposal: {
          atomic: false,
          reasoning: breakdownReasoning,
          steps: breakdownSteps,
        },
        parent: { ...quest, id: String(quest.id ?? quest.title) },
        allQuests: localQuests(),
        initiator: breakdownInitiator(),
      });
      message = "";
    } catch (e) {
      breakdownPreview = null;
      message = (e as Error)?.message || $t("detail.stepsUnwirable");
    }
  }

  async function requestBreakdown() {
    if (breakingDown || !quest) return;
    breakingDown = true;
    message = "";
    // The current draft stays visible while regenerating and survives a failed
    // request — only a fresh proposal replaces it.
    try {
      const proposal = await requestBreakdownProposal({
        task: { ...quest, id: String(quest.id ?? quest.title) },
        allQuests: localQuests(),
        holonContext: $holonName ? `Holon: ${$holonName}.` : undefined,
      });
      breakdownReasoning = proposal.reasoning || "";
      if (proposal.atomic || proposal.steps.length === 0) {
        // The model declined — keep the panel open, empty, so the user can
        // still add their own steps (or regenerate).
        breakdownInfo = proposal.reasoning || $t("detail.atomicStep");
        breakdownSteps = [];
        breakdownPreview = null;
      } else {
        breakdownInfo = "";
        breakdownSteps = proposal.steps;
        rebuildBreakdownPreview();
      }
    } catch (e) {
      message = (e as Error)?.message || $t("detail.breakdownFailed");
    } finally {
      breakingDown = false;
    }
  }

  /** Click a proposed piece away; step-index references shift down with it. */
  function removeBreakdownStep(index: number) {
    if (!breakdownSteps) return;
    breakdownSteps = breakdownSteps
      .filter((_, i) => i !== index)
      .map((s) => ({
        ...s,
        dependsOnSteps: s.dependsOnSteps
          .filter((j) => j !== index)
          .map((j) => (j > index ? j - 1 : j)),
      }));
    rebuildBreakdownPreview();
  }

  /** Add a user-written step (a parallel prerequisite of the goal). */
  function addBreakdownStep() {
    const title = newStepTitle.trim();
    if (!title) return;
    breakdownSteps = [
      ...(breakdownSteps ?? []),
      {
        title,
        description: "",
        existingTaskId: "",
        category: "",
        dependsOnSteps: [],
        dependsOnExisting: [],
      },
    ];
    newStepTitle = "";
    rebuildBreakdownPreview();
  }

  function cancelBreakdown() {
    breakdownSteps = null;
    breakdownPreview = null;
    breakdownReasoning = "";
    breakdownInfo = "";
    newStepTitle = "";
  }

  /** A draft step's prerequisites, as human titles (steps + existing tasks). */
  function stepDepsLabel(step: BreakdownStep): string {
    const all = localQuests();
    const names = [
      ...step.dependsOnSteps.map(
        (j) => breakdownSteps?.[j]?.title ?? $t("detail.stepN", { n: j + 1 }),
      ),
      ...step.dependsOnExisting.map(
        (id) => all.find((t) => String(t.id) === id)?.title ?? id,
      ),
    ];
    return names.join(", ");
  }

  /** The existing task a draft step reuses, as a human title ('' if new). */
  function stepReuseTitle(step: BreakdownStep): string {
    if (!step.existingTaskId) return "";
    return (
      localQuests().find((t) => String(t.id) === step.existingTaskId)?.title ??
      step.existingTaskId
    );
  }

  // ── Steps ────────────────────────────────────────────────────────────────
  // A task's sub-tasks are the quests it waits on (core `stepsOf`): the same
  // edges the graph draws. They are read from the live record so a step
  // added from the card appears on it as soon as the write echoes back.
  $: steps =
    quest && !isNew
      ? stepsOf(
          { ...(liveQuest ?? quest), id: String(quest.id ?? quest.title) },
          $rawQuests,
        )
      : [];
  // Steps are written to this holon's graph, so only its own stored cards
  // grow them (a hologram's or a federated card's steps belong elsewhere).
  $: canSteps =
    quest != null &&
    !isNew &&
    $isLoggedIn &&
    !sourceRef(quest, String(quest.id ?? quest.title));
  $: openSteps = steps.filter((q) => !isQuestSettled(q)).length;

  /** Open a step's own card in place of this one. */
  function openStep(step: Quest) {
    selection.set({
      kind: questKind(step) === "event" ? "event" : "task",
      quest: step,
    });
  }

  /** One typed step: created and wired as a prerequisite in a single go. */
  async function addStep() {
    const title = newStepTitle.trim();
    if (!title || !quest || saving) return;
    const parent = await freshQuest(quest);
    let preview: ApplyBreakdownResult;
    try {
      preview = applyBreakdownProposal({
        proposal: {
          atomic: false,
          reasoning: "",
          steps: [
            {
              title,
              description: "",
              existingTaskId: "",
              category: String(parent.category ?? ""),
              dependsOnSteps: [],
              dependsOnExisting: [],
            },
          ],
        },
        parent: { ...parent, id: String(parent.id ?? parent.title) },
        allQuests: localQuests(),
        initiator: breakdownInitiator(),
      });
    } catch (e) {
      message = (e as Error)?.message || $t("detail.stepsUnwirable");
      return;
    }
    newStepTitle = "";
    const ok = await writeSteps(preview, parent);
    if (!ok) newStepTitle = title; // nothing landed: the words come back
  }

  async function confirmBreakdown() {
    if (!breakdownPreview || !quest) return;
    if (await writeSteps(breakdownPreview, await freshQuest(quest)))
      cancelBreakdown();
  }

  /**
   * Write new steps, then link them on the parent. Steps first, parent last
   * — a partial failure leaves the goal unwired rather than depending on
   * tasks that don't exist. The card stays open: the steps show up on it.
   */
  async function writeSteps(
    preview: ApplyBreakdownResult,
    parent: Quest,
  ): Promise<boolean> {
    if (!$holonId) return false;
    saving = true;
    message = "";
    try {
      const writer = await getWriter($holonId, (m) => (message = m));
      let saved = 0;
      for (const q of preview.newQuests) {
        if (await writer.put("quests", q)) saved++;
        else break;
      }
      if (saved < preview.newQuests.length) {
        if (!message) {
          message = $t("detail.partialSteps", {
            saved,
            total: preview.newQuests.length,
          });
        }
        return false;
      }
      // Link on the freshest parent copy so a concurrent edit isn't clobbered;
      // merge rather than replace its dependency list for the same reason.
      const dependencies = [
        ...new Set([
          ...((parent.dependencies as string[] | undefined) ?? []).map(String),
          ...preview.parentDependencies,
        ]),
      ];
      const ok = await writer.put("quests", { ...parent, dependencies });
      if (!ok && !message) message = $t("detail.linkStepsFailed");
      return ok;
    } catch (e) {
      message = (e as Error)?.message || $t("detail.createStepsFailed");
      return false;
    } finally {
      saving = false;
    }
  }
  let celebrate = false;
  let celebrateTimer: ReturnType<typeof setTimeout> | null = null;

  function party() {
    if (celebrateTimer) clearTimeout(celebrateTimer);
    celebrate = true;
    celebrateTimer = setTimeout(() => (celebrate = false), 1300);
  }

  // Edit form fields
  let fTitle = "";
  let fDate = "";
  let fTime = "";
  let fEndDate = "";
  let fEndTime = "";
  let fLocation = "";
  let fPriority: TaskPriority = "none";
  let fDueDate = "";
  let fCategory = "";
  let fDescription = "";
  let fType = "other";
  let fValue = 0;
  let fFrequency: QuestFrequency | null = null;
  // Task or event — the switch that moves a card between the two boards.
  let fKind: SwitchableKind = "task";
  // The hosts of an event. Kept while the switch reads "task" so flipping it
  // back to "event" doesn't lose them; only saved on an event.
  let fHosts: QuestParticipant[] = [];
  // Who takes part. Anyone can be put on (or taken off) the roster from the
  // form — the same list a self-service Join/Leave edits one person at a time.
  let fParticipants: QuestParticipant[] = [];
  // Both of these hang off the start date, and — like the schedule rules
  // further down — they shape what is shown and saved rather than the fields
  // themselves, so a date that reads empty for a keystroke doesn't throw the
  // choice away: it comes back with the date.
  //
  // A cadence counts from the start date; without one there is nothing to
  // repeat (and the chips disable).
  $: effectiveFrequency = fDate ? fFrequency : null;
  // An event is a moment; an undated one would fall off the calendar without
  // landing anywhere else, so it reads as a task until the date is there
  // (and the Event chip disables, exactly like the cadence chips).
  $: effectiveKind = fDate ? fKind : "task";

  // Category is a real <select> dropdown over existing categories, with a
  // sentinel entry that swaps in a free-text input so a brand-new category can
  // still be typed. (A <datalist> typeahead doesn't reliably surface a visible
  // dropdown on kiosk/touch displays.)
  const NEW_CATEGORY = "\u0000new"; // NUL sentinel: no real category can collide
  let addingCategory = false;
  function onCategorySelect(e: Event) {
    const v = (e.currentTarget as HTMLSelectElement).value;
    if (v === NEW_CATEGORY) {
      fCategory = "";
      addingCategory = true;
    } else {
      fCategory = v;
    }
  }

  // Library-thing categories work the same way: the default types first, then
  // any custom categories already used across the library (federated included),
  // then the new-category sentinel. Types are canonically lowercase.
  const DEFAULT_THING_TYPES: string[] = [
    LIBRARY_TYPES.TOOL,
    LIBRARY_TYPES.BOOK,
    LIBRARY_TYPES.EQUIPMENT,
    LIBRARY_TYPES.ACCOMMODATION,
    LIBRARY_TYPES.OTHER,
  ];
  $: thingTypeOptions = [
    ...DEFAULT_THING_TYPES,
    ...[
      ...new Set(
        [
          ...$rawLibrary.map((i) => String(i.type ?? "")),
          fType, // the item's own type always stays selectable
        ]
          .map((t) => t.trim().toLowerCase())
          .filter((t) => t.length > 0 && !DEFAULT_THING_TYPES.includes(t)),
      ),
    ].sort((a, b) => a.localeCompare(b)),
  ];
  let addingThingType = false;
  function onThingTypeSelect(e: Event) {
    const v = (e.currentTarget as HTMLSelectElement).value;
    if (v === NEW_CATEGORY) {
      fType = "";
      addingThingType = true;
    } else {
      fType = v;
    }
  }

  function pad(n: number): string {
    return String(n).padStart(2, "0");
  }
  function toDateInput(d: Date): string {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // ── The schedule editor ───────────────────────────────────────────────────
  // Two rows, no modes: a start (date + optional clock) and an end. An end date
  // on a later day is what makes the card a multi-day event — there is nothing
  // extra to learn or switch on. Core owns what the fields mean once stored
  // (`buildScheduleFields`); the rules below only keep the pair coherent.
  //
  // They shape what is summarized and saved, never the inputs themselves: a
  // date/time input reads "" (or an early clock) while one of its parts is
  // being typed, and wiping a field on that passing value made the end time
  // vanish under the user's fingers.
  $: schedule = coherentSchedule(fDate, fTime, fEndDate, fEndTime);
  function coherentSchedule(
    startDate: string,
    startTime: string,
    endDate: string,
    endTime: string,
  ) {
    // An undated card is a backlog task: no clock, no end.
    if (!startDate)
      return { startDate, startTime: "", endDate: "", endTime: "" };
    // An end that fell behind the start is dragged along rather than stored
    // backwards. (ISO day and HH:MM strings both compare correctly as text.)
    if (endDate && endDate < startDate) endDate = startDate;
    // An all-day card has no clock, so an end time can't outlive the start
    // time. Within one day an end before the start is no end at all; across
    // days the two clocks are independent.
    if (
      !startTime ||
      ((!endDate || endDate === startDate) && endTime <= startTime)
    )
      endTime = "";
    return { startDate, startTime, endDate, endTime };
  }

  /** What the two rows currently add up to; blank while the card is undated. */
  $: scheduleSummary = fDate
    ? summarize(buildScheduleFields(schedule), $locale)
    : "";

  // One sentence for a stored schedule, used both on the card and live under
  // the edit fields — so what you're about to save reads exactly as it will.
  const SPAN_DAY: Intl.DateTimeFormatOptions = {
    weekday: "short",
    day: "numeric",
    month: "short",
  };
  function summarize(
    q: { when?: string; ends?: string; until?: string },
    loc: string,
  ): string {
    const s = questSchedule(q);
    if (!s.start) return $t("detail.noDate");
    const clock = (d: Date) =>
      d.toLocaleTimeString(loc, { hour: "2-digit", minute: "2-digit" });
    if (s.multiDay && s.end) {
      const edge = (d: Date) =>
        d.toLocaleDateString(loc, SPAN_DAY) + (s.allDay ? "" : ` ${clock(d)}`);
      return `${edge(s.start)} → ${edge(s.end)} · ${$t("detail.dayCount", {
        n: s.days,
      })}`;
    }
    const day = s.start.toLocaleDateString(loc, {
      weekday: "short",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    if (s.allDay) return day;
    return s.end
      ? `${day} · ${clock(s.start)}–${clock(s.end)}`
      : `${day} · ${clock(s.start)}`;
  }

  // The date line: for an occurrence, THAT occurrence's schedule (core shifts
  // the series' span onto it); otherwise the series' — or the one-off's — own.
  function whenText(loc: string): string {
    if (!quest) return $t("detail.noDate");
    return summarize(
      occurrenceWhen
        ? { ...quest, ...shiftSchedule(quest, occurrenceWhen) }
        : quest,
      loc,
    );
  }
  // "↻ every week · since 1 Sep" — the series' own start, whichever
  // occurrence the card was opened from.
  function repeatsText(loc: string): string {
    const start = questSchedule(quest).start;
    if (!frequency || !start) return "";
    return $t("detail.repeatsLine", {
      cadence: freqLabel(frequency),
      start: start.toLocaleDateString(loc, SPAN_DAY),
    });
  }

  // ── Lock one card ────────────────────────────────────────────────────
  // An own card is locked from here: sealed on the relays, read by this
  // hub's members and the holons it is shared with — never by a key anyone
  // types (see @holons/core/privacy). A whole board is locked from its own
  // settings, and its cards follow it. Foreign cards (holograms, federated
  // copies) are their owner's to lock.
  let lockable = false;
  let lockOpen = false;
  let cardLocked = false;
  $: lockLens = sel ? (sel.kind === "thing" ? "library" : "quests") : "";
  $: lockId = sel
    ? String(sel.kind === "thing" ? sel.item.id : (sel.quest.id ?? ""))
    : "";
  $: void checkLockable(sel, $holonId, $isLoggedIn);

  async function checkLockable(
    s: typeof sel,
    holon: string | null,
    loggedIn: boolean,
  ) {
    lockable = false;
    lockOpen = false;
    cardLocked = false;
    if (!s || !holon) return;
    const rec = s.kind === "thing" ? s.item : s.quest;
    const id = String(rec.id ?? "");
    if (!id || sourceRef(rec, id)) return;
    const lens = s.kind === "thing" ? "library" : "quests";
    try {
      const hs = await getHolosphere();
      const flags = (await privacyOfHolon(hs, holon))[lens];
      if (s !== sel) return;
      cardLocked = !!flags?.locked || !!flags?.items.includes(id);
      lockable = loggedIn;
    } catch {
      lockable = false;
    }
  }

  const onAudienceChange = (e: CustomEvent<Audience>) => {
    cardLocked = e.detail.locked;
  };

  /** A task's form fields, from the card that was just opened. */
  function loadForm(s: NonNullable<typeof sel>) {
    if (s.kind === "thing") return;
    editSel = s;
    const q = s.quest;
    fTitle = q.title ?? "";
    fLocation = String(q.location ?? "");
    fCategory = String(q.category ?? "");
    fPriority = taskPriority(q);
    fDueDate = String(q.dueDate ?? "").slice(0, 10);
    addingCategory = false;
    fDescription = String(q.description ?? "");
    // Core splits the stored schedule back into the four form fields.
    ({
      startDate: fDate,
      startTime: fTime,
      endDate: fEndDate,
      endTime: fEndTime,
    } = scheduleToFields(q));
    fFrequency = questFrequency(q);
    // Core names the kind; legacy spellings ('quest', 'meeting') fold into
    // the two the switch offers. A marketplace card never reaches the
    // switch, so the fallback is harmless.
    fKind = questKind(q) === "event" ? "event" : "task";
    // Read as an event either way, so hosts survive a trip through "task".
    fHosts = hostsOf({ ...q, type: "event" });
    fParticipants = Array.isArray(q.participants) ? [...q.participants] : [];
    savedRoster = q.participants;
  }

  /** A thing opens its edit form; a task opens its details drawer. */
  function startEdit() {
    if (!sel) return;
    message = "";
    if (sel.kind !== "thing") {
      detailsOpen = true;
      return;
    }
    editSel = sel;
    fType =
      String(sel.item.type ?? "")
        .trim()
        .toLowerCase() || "other";
    addingThingType = false;
    fDescription = String(sel.item.description ?? "");
    fValue = Number(sel.item.value ?? 0);
    editing = true;
  }

  function requestLogin() {
    loginOpen.set(true);
  }

  // ── Share ────────────────────────────────────────────────────────────────
  // The link that opens this very card (`/<holon>/tasks?task=<id>`, see
  // cardlink.ts) from wherever the board is served — the same URL the
  // address bar mirrors while the card is up. A local draft has none yet.
  $: linkUrl =
    sel && $holonId && typeof location !== "undefined"
      ? selectionCardUrl(publicOrigin(), segmentFor($holonId), sel)
      : null;
  let copied = false;
  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  async function copyLink() {
    if (!linkUrl) return;
    try {
      await navigator.clipboard.writeText(linkUrl);
      copied = true;
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => (copied = false), 1800);
    } catch {
      showNotice($t("clipboard.writeFailed"));
    }
  }

  // ── Chat & whiteboard ──────────────────────────────────────────────────────
  // Hang off the task where it really lives (a hologram resolves to its
  // source, core `taskRef`), so everyone looking at one task shares them.
  // The board link is read from the live record, so one someone else made
  // replaces the snapshot's "none yet".
  $: taskKey = quest && !isNew ? String(quest.id ?? quest.title ?? "") : "";
  $: chatRef =
    quest && taskKey && $holonId ? taskRef(quest, $holonId, taskKey) : null;
  $: liveQuest = taskKey
    ? ($rawQuests.find((x) => String(x.id ?? x.title) === taskKey) ?? quest)
    : null;
  let minted: { key: string; url: string } | null = null;
  $: boardHref =
    boardUrlOf(liveQuest) ??
    (minted && chatRef && minted.key === `${chatRef.holon}|${chatRef.key}`
      ? minted.url
      : null);
  let chatOpen = false;
  let chatFor = "";
  $: if (taskKey !== chatFor) {
    chatFor = taskKey;
    chatOpen = false;
  }
  let boardBusy = false;
  async function startBoard() {
    if (!chatRef || boardBusy) return;
    const ref = chatRef;
    // Open the tab inside the tap: Safari blocks a window opened after an await.
    const w = window.open("about:blank", "_blank");
    boardBusy = true;
    try {
      const url = await openBoard(ref);
      if (!url) throw new Error("not saved");
      minted = { key: `${ref.holon}|${ref.key}`, url };
      if (w) {
        w.opener = null;
        w.location.href = url;
      } else {
        window.open(url, "_blank", "noopener");
      }
    } catch {
      w?.close();
      showNotice($t("detail.boardFailed"));
    } finally {
      boardBusy = false;
    }
  }

  /**
   * The edited quest as it would be stored, from the form fields over the card
   * that was opened for editing (null when the form is not a quest's).
   */
  function buildQuest(): Quest | null {
    if (!editSel || editSel.kind === "thing") return null;
    const base = editSel.quest;
    // Core turns the local form fields into the stored schedule: UTC instants
    // for a timed card, bare dates for an all-day one, and an inclusive end
    // date for a span. Cleared fields are blanked, never deleted (older readers expect them),
    // on `ends` and its legacy `until` alias alike.
    const timing: Partial<Quest> = buildScheduleFields(
      coherentSchedule(fDate, fTime, fEndDate, fEndTime),
    );
    // The roster is saved through core, which keeps the participate-XOR-
    // appreciate rule (a member put on the list stops appreciating).
    return setParticipants(
      {
        ...base,
        title: fTitle.trim() || base.title,
        location: fLocation.trim() || undefined,
        category: fCategory.trim() || undefined,
        description: fDescription.trim() || undefined,
        ...timing,
        // The cadence (core also drops the bot scheduler's handle when it is
        // cleared, so the bot stops spawning occurrences). Only a dated card
        // can repeat, so an undated one is saved without a cadence.
        ...setQuestFrequency(base, timing.when ? fFrequency : null),
        // Task ↔ event. Core refuses to retype a marketplace item, so an offer
        // that somehow reached this form keeps its own lifecycle.
        ...setQuestKind(base, timing.when ? fKind : "task"),
        ...(timing.when && fKind === "event" ? { hosts: fHosts } : {}),
        // Work fields stay off the record unless set (or were already there).
        ...(fPriority !== "none" || base.priority
          ? { priority: fPriority }
          : {}),
        ...(fDueDate || base.dueDate ? { dueDate: fDueDate } : {}),
      },
      fParticipants,
    );
  }

  async function putQuest(edited: Quest): Promise<boolean> {
    // A card federated in from a partner (or a resolved hologram) is edited
    // where it lives, under the source's key — writing our own holon would fork
    // a stray local copy. Provenance tags are never persisted.
    const target = questWriteTarget(edited, $holonId);
    if (!target) return false;
    const { holon, record: updated } = target;
    // A key the source holon does not seat would be stored but never shown
    // there: say so instead of "saving" into the void.
    if (target.foreign && !(await acceptedIn(holon))) {
      message = $t("detail.editHeld", { holon: nameFor(holon) });
      return false;
    }
    const writer = await getWriter(holon, (m) => (message = m));
    const ok = await writer.put("quests", updated);
    if (!ok) {
      if (!message) message = $t("detail.saveFailed");
      return false;
    }
    message = "";
    // Core mirrored the card into the holon of everyone put on the roster and
    // dropped it from whoever was taken off — that is part of the write. What
    // is left for the board is asking the bot to re-render the quest's
    // Telegram messages; core names the chats (the group's, the DM of whoever
    // joined or left), the proxy lets this session ask for its own and the
    // group's.
    const before = savedRoster;
    savedRoster = updated.participants;
    const me = $currentUser;
    if (!me) return true;
    void refreshQuestMessages({
      holon,
      quest: updated,
      before: { participants: before ?? [] },
      questId: String(updated.id),
      user: me,
    });
    return true;
  }

  /** A new card is created on the tap of Create; an existing one autosaves. */
  async function saveQuest() {
    const updated = buildQuest();
    if (!updated) return;
    saving = true;
    message = "";
    const ok = await putQuest(updated);
    saving = false;
    if (ok) closeDetail();
  }

  /** The edited library item as it would be stored. */
  function buildThing(): Record<string, unknown> | null {
    if (!editSel || editSel.kind !== "thing") return null;
    const item = editSel.item;
    // A federated/hologram item is owned by another holon — edit it there, not
    // in our own lens, or we fork a stray local copy that shadows (and unlinks)
    // the federated original. Also drop read-side provenance tags so the kiosk's
    // `_holon` marker (or a resolved `_hologram`/`_federation` envelope) is never
    // persisted onto the stored item.
    const ref = sourceRef(item, String(item.id));
    const clean: Record<string, unknown> = { ...item };
    delete clean._holon;
    delete clean._hologram;
    delete clean._federation;
    return {
      ...clean,
      id: ref?.key ?? item.id,
      // Categories are canonically lowercase ('tool', 'book', …); a freshly
      // typed one is normalised the same way so it dedupes across items.
      type: fType.trim().toLowerCase() || "other",
      description: fDescription.trim(),
      value: Number(fValue) || 0,
    };
  }

  async function putThing(
    item: LibraryItem,
    updated: Record<string, unknown>,
  ): Promise<boolean> {
    const holon = sourceRef(item, String(item.id))?.holon ?? $holonId;
    if (!holon) return false;
    const writer = await getWriter(holon, (m) => (message = m));
    const ok = await writer.put("library", updated);
    if (ok) message = "";
    else if (!message) message = $t("detail.couldNotSave");
    return ok;
  }

  // ── Autosave ─────────────────────────────────────────────────────────────
  // Editing an existing card writes as you go (a new card still waits for
  // Create — it needs its title first). The card being edited is captured in
  // `editSel`, so a write that lands after the modal moved on still goes to
  // the card it was typed into.
  let editSel: typeof sel = null;
  /** The roster as last written, so a DM refresh follows each real change. */
  let savedRoster: Quest["participants"] | undefined;
  type Edit =
    | { kind: "quest"; record: Quest }
    | { kind: "thing"; item: LibraryItem; record: Record<string, unknown> };
  const autosave = createAutosave<Edit>(
    () => {
      if (!editSel) return null;
      if (editSel.kind === "thing") {
        const record = buildThing();
        return record ? { kind: "thing", item: editSel.item, record } : null;
      }
      if (editSel.isNew) return null;
      const record = buildQuest();
      return record ? { kind: "quest", record } : null;
    },
    (e) =>
      e.kind === "quest" ? putQuest(e.record) : putThing(e.item, e.record),
  );
  $: autosave.watch(
    isThing
      ? editing
        ? JSON.stringify([fType, fDescription, fValue])
        : null
      : !canEdit || isNew
        ? null
        : JSON.stringify([
            fTitle,
            fDate,
            fTime,
            fEndDate,
            fEndTime,
            fFrequency,
            fKind,
            fHosts,
            fParticipants,
            fCategory,
            fLocation,
            fDescription,
            fPriority,
            fDueDate,
          ]),
  );
  onDestroy(() => void autosave.flush());

  /** Leave the form: what is still waiting is written, then the card closes. */
  async function doneEditing() {
    saving = true;
    const ok = await autosave.flush();
    saving = false;
    if (ok) closeDetail();
  }

  /**
   * Tick this occurrence off, or back on. Ticking it off credits the people
   * who took part THIS time exactly like a one-off task — the same confirm
   * dialog, the same REA events priced by the holon's equation (see
   * `recordOccurrenceCompletion`) — while the series itself stays open.
   * Un-ticking is a plain edit, as for a one-off marked ongoing again.
   */
  async function toggleOccurrence() {
    if (!sel || sel.kind === "thing" || !$holonId || !occurrenceWhen) return;
    const user = $currentUser;
    if (!user) {
      loginOpen.set(true);
      return;
    }
    saving = true;
    message = "";
    const fresh = await freshQuest(sel.quest);
    const when = occurrenceWhen;
    if (isOccurrenceCompleted(fresh, when)) {
      const updated = {
        ...fresh,
        completedOccurrences: toggleOccurrenceCompleted(fresh, when),
      };
      const writer = await getWriter($holonId, (m) => (message = m));
      const ok = await writer.put("quests", updated);
      saving = false;
      if (ok) closeDetail();
      else if (!message) message = $t("detail.couldNotSave");
      return;
    }
    const result = checkOccurrenceComplete(fresh, when);
    if (!result.ok) {
      saving = false;
      message =
        result.reason === "already-completed"
          ? $t("tasks.alreadyCompleted")
          : $t("tasks.stopped");
      return;
    }
    saving = false;
    const hid = $holonId;
    // Confirm who was there this time (for honest REA), then record + celebrate.
    completionRequest.set({
      task: fresh,
      onConfirm: async (adjusted) => {
        try {
          const { ok } = await recordOccurrenceCompletion(
            hid,
            fresh,
            when,
            adjusted.participants ?? [],
            user.id,
          );
          if (ok) {
            closeDetail();
            setTimeout(party, 180);
          } else message = $t("detail.couldNotSave");
        } catch (err) {
          message = (err as Error)?.message || $t("detail.completeFailed");
        }
      },
    });
  }

  async function completeQuest() {
    if (!sel || sel.kind === "thing" || !$holonId) return;
    const user = $currentUser;
    if (!user) {
      loginOpen.set(true);
      return;
    }
    saving = true;
    message = "";
    // Status guard up front, on the freshest copy. Participation is decided in
    // the confirm dialog — no "join the task first" step.
    const fresh = await freshQuest(sel.quest);
    const result = checkComplete(fresh);
    if (!result.ok) {
      saving = false;
      message =
        result.reason === "already-completed"
          ? $t("tasks.alreadyCompleted")
          : $t("tasks.stopped");
      return;
    }
    saving = false;
    const hid = $holonId;
    // Confirm participants (for REA), then record + celebrate.
    completionRequest.set({
      task: fresh,
      onConfirm: async (adjusted) => {
        try {
          const { ok } = await recordCompletion(hid, adjusted, user.id);
          if (ok) {
            closeDetail(); // close the detail card first, then celebrate
            setTimeout(party, 180);
          } else message = $t("detail.couldNotSave");
        } catch (err) {
          message = (err as Error)?.message || $t("detail.completeFailed");
        }
      },
    });
  }

  async function deleteQuest() {
    if (!sel || sel.kind === "thing" || !$holonId) return;
    const user = $currentUser;
    if (!user) {
      loginOpen.set(true);
      return;
    }
    const localId = String(sel.quest.id ?? sel.quest.title);
    // Core decides where a delete lands (`deleteRef`): a hologram loses only
    // our local mirror, a federation-aggregated card resolves to its owner
    // holon, our own task deletes in place.
    const ref = deleteRef(sel.quest, $holonId, localId);
    const foreign = ref.kind === "federated";
    if (
      typeof window !== "undefined" &&
      !window.confirm(
        $t(foreign ? "detail.hideConfirm" : "detail.deleteConfirm", {
          title: quest?.title ?? $t("detail.thisTask"),
        }),
      )
    )
      return;
    saving = true;
    message = "";
    // A federation-aggregated card is someone else's record: it has no local
    // node, and this viewer has no business tombstoning it in its owner's
    // lens. "Delete" therefore means MUTE — a hide-entry in THIS holon's
    // `hidden` lens (core owns the shape; +layout filters the quests feed
    // against it). The original stays untouched for its holon, and un-hiding
    // is possible because nothing was destroyed.
    if (foreign) {
      const writer = await getWriter($holonId, (m) => (message = m));
      const ok = await writer.put(
        HIDDEN_LENS,
        buildHiddenEntry(
          { holon: ref.holon, lens: "quests", key: ref.key },
          { by: user.id },
        ),
      );
      saving = false;
      if (ok) closeDetail();
      else if (!message) message = $t("detail.hideFailed");
      return;
    }
    // Soft-delete: write a `_deleted: true` tombstone (the bot's convention)
    // rather than a hard `put(null)`. A hard delete used to leave a husk node that the old graph
    // keeps re-emitting; the live subscription forwards it (it only swallows a
    // clean null), so the board flips between the real card and an empty
    // "Untitled" phantom — re-triggering the FLIP reshuffle indefinitely. A
    // tombstone is a stable object that both `isDone` and the lens aggregator
    // drop cleanly, so the card just leaves.
    //
    // WHERE it lands: `ref` is local for both a hologram (our mirror goes, the
    // source holon's task stays) and our own task. HoloSphere itself never
    // follows a pointer for a `_deleted: true` payload, so this tombstone
    // cannot reach the original.
    const tombstone: Record<string, unknown> = {
      ...sel.quest,
      id: ref.key,
      _deleted: true,
    };
    // Read-side provenance tags — never persist them.
    delete tombstone._holon;
    delete tombstone._hologram;
    delete tombstone._federation;
    const writer = await getWriter(ref.holon, (m) => (message = m));
    const ok = await writer.put("quests", tombstone);
    saving = false;
    if (ok) closeDetail();
    else if (!message) message = $t("detail.deleteFailed");
  }

  async function joinQuest() {
    if (!sel || sel.kind === "thing" || !$holonId) return;
    const user = $currentUser;
    if (!user) {
      loginOpen.set(true);
      return;
    }
    saving = true;
    message = "";
    try {
      // A federated/hologram quest lives in its owner's graph — membership must
      // be written there, not onto the local pointer. lib/membership resolves
      // that, reads fresh, and applies core's participate-XOR-appreciate rule.
      const id = String(sel.quest.id ?? sel.quest.title);
      const ref = sourceRef(sel.quest, id);
      const ok = await toggleJoin($holonId, id, user, ref);
      if (ok === "held-join" || ok === "held-leave")
        message = $t(
          ok === "held-join" ? "detail.joinHeld" : "detail.leaveHeld",
          { holon: nameFor(ref?.holon ?? $holonId) },
        );
      else if (ok) closeDetail();
      else message = $t("detail.joinFailed");
    } catch (err) {
      message = (err as Error)?.message || $t("detail.joinFailed");
    } finally {
      saving = false;
    }
  }

  async function appreciate() {
    if (!sel || sel.kind === "thing" || !$holonId) return;
    const user = $currentUser;
    if (!user) {
      loginOpen.set(true);
      return;
    }
    saving = true;
    message = "";
    try {
      // Same owner-holon routing as joinQuest; appreciating removes you from
      // participants and feeds the REA appreciation-exchange on completion.
      const id = String(sel.quest.id ?? sel.quest.title);
      const ok = await toggleAppreciate(
        $holonId,
        id,
        user,
        sourceRef(sel.quest, id),
      );
      if (ok) closeDetail();
      else message = $t("detail.couldNotSave");
    } catch (err) {
      message = (err as Error)?.message || $t("detail.couldNotSave");
    } finally {
      saving = false;
    }
  }

  // ── Booking form (borrow for a chosen stretch, like the web library) ───────
  // Tapping Borrow opens a From/Until pair with quick length chips instead of
  // borrowing for a hard-coded week. Each edge is a date plus an optional
  // clock, the schedule editor's shape: no time means whole days (a drill for
  // the week), a time means by the clock (a car for an hour). Core's
  // `bookItem` owns the meaning: it appends to `bookings[]` (the canonical
  // borrow state) and rejects overlaps.
  let booking = false;
  let bStart = "";
  let bEnd = "";
  let bStartTime = "";
  let bEndTime = "";
  const HOUR_CHIPS = [
    { hours: 1, labelKey: "detail.len1h" },
    { hours: 2, labelKey: "detail.len2h" },
    { hours: 4, labelKey: "detail.len4h" },
  ] as const;
  const LENGTH_CHIPS = [
    { days: 1, labelKey: "detail.len1day" },
    { days: 3, labelKey: "detail.len3days" },
    { days: 7, labelKey: "detail.len1week" },
    { days: 14, labelKey: "detail.len2weeks" },
  ] as const;

  /** `day` + `time` moved by `minutes`, back as the two input values. */
  function shiftClock(
    day: string,
    time: string,
    minutes: number,
  ): { day: string; time: string } {
    const d = new Date(`${day}T${time}`);
    d.setMinutes(d.getMinutes() + minutes);
    return {
      day: toDateInput(d),
      time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
    };
  }

  /** The next quarter hour from now — where a booking by the clock starts. */
  function nextQuarter(): string {
    const d = new Date();
    d.setMinutes(Math.ceil((d.getMinutes() + 1) / 15) * 15, 0, 0);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  /** An hour chip: by the clock, `hours` long from the start time (or from
   *  the coming quarter hour / 09:00 on a later day when none is set). */
  function bookHours(hours: number) {
    if (!bStart) return;
    if (!bStartTime)
      bStartTime = bStart === toDateInput(new Date()) ? nextQuarter() : "09:00";
    const end = shiftClock(bStart, bStartTime, hours * 60);
    bEnd = end.day;
    bEndTime = end.time;
  }

  /** A day chip: whole days, so any clock is dropped. */
  function bookDays(days: number) {
    bStartTime = "";
    bEndTime = "";
    bEnd = addDaysKey(bStart, days);
  }

  /** The start clock was edited: no time means whole days again; a first time
   *  proposes one hour, ending the same day. */
  function onStartTime() {
    if (!bStartTime) bEndTime = "";
    else if (!bEndTime) bookHours(1);
  }

  $: bookedHours =
    bStart && bEnd && bStartTime && bEndTime
      ? (new Date(`${bEnd}T${bEndTime}`).getTime() -
          new Date(`${bStart}T${bStartTime}`).getTime()) /
        3_600_000
      : 0;

  function addDaysKey(key: string, n: number): string {
    const d = new Date(`${key}T00:00:00`);
    d.setDate(d.getDate() + n);
    return toDateInput(d);
  }

  /** Short human label for a booking bound: "Jul 27", or "Jul 27, 14:00"
   *  when it carries a clock. */
  function fmtDay(loc: string, d: string): string {
    const day = new Date(`${dayKey(d)}T00:00:00`).toLocaleDateString(loc, {
      day: "numeric",
      month: "short",
    });
    return timeOf(d) ? `${day}, ${timeOf(d)}` : day;
  }

  /** A booking's stretch: "Jul 27 → Jul 30", "Jul 27, 14:00–15:00". */
  function fmtSpan(loc: string, b: { start: string; end: string }): string {
    if (isTimedBooking(b) && dayKey(b.start) === dayKey(b.end))
      return `${fmtDay(loc, b.start)}–${timeOf(b.end)}`;
    return `${fmtDay(loc, b.start)} → ${fmtDay(loc, b.end)}`;
  }

  // The clock at minute grain: a booking starts and ends without the item
  // being written, so what the card says has to follow the time.
  $: clock = new Date($minute * 60_000);

  // Upcoming/active bookings, soonest first — shown on the card so a free
  // range is easy to pick. (Recomputed per selected item; capped for space.)
  $: upcomingBookings = item
    ? getDisplayBookings(item)
        .filter((b) => !isBookingPast(b, clock))
        .slice(0, 3)
    : [];

  // Where the thing is right now — core reads it from the bookings. The
  // status line ("Out · Alex") comes from the booking holding it, so a
  // federated borrow can say which holon it came in from.
  $: status = item
    ? bookingStatus(item, clock)
    : { state: "available" as const, booking: null, next: null };
  $: activeBooking = status.booking;

  function startBooking() {
    if (!item) return;
    const actor = borrowActor();
    if (!actor) return requestLogin();
    message = "";
    changingId = null;
    // Default to the first free day: today, or the day after the booking that
    // covers today (so "book ahead" on an item that's out starts sensibly).
    // A booking by the clock leaves the rest of its day free, so it does not
    // push the start along.
    let start = toDateInput(new Date());
    const busy = findOverlappingBooking(item, start, start);
    if (busy && !isTimedBooking(busy)) start = addDaysKey(dayKey(busy.end), 1);
    bStart = start;
    bEnd = addDaysKey(start, 7);
    bStartTime = "";
    bEndTime = "";
    booking = true;
  }

  // Moving the start past the end drags the end along (never an inverted range).
  $: if (booking && bStart && bEnd && bEnd < bStart) bEnd = bStart;

  // What the form adds up to, as the bounds core stores.
  $: bookFrom = bStart ? bookingBound(bStart, bStartTime) : "";
  $: bookUntil = bEnd
    ? bookingBound(bEnd, bStartTime ? bEndTime || bStartTime : "")
    : "";

  async function confirmBooking() {
    if (!sel || sel.kind !== "thing" || !$holonId || !bookFrom || !bookUntil)
      return;
    const actor = borrowActor();
    if (!actor) return requestLogin();
    message = "";
    // By the clock, the end has to come after the start.
    if (bStartTime && bookUntil <= bookFrom) {
      message = $t("detail.invalidRange");
      return;
    }
    saving = true;
    // Fast-path UX check on the on-screen copy; core re-validates against the
    // stored item on write.
    const conflict = findOverlappingBooking(
      sel.item,
      bookFrom,
      bookUntil,
      changingId ?? undefined,
    );
    if (conflict) {
      saving = false;
      message = $t("detail.overlaps", {
        who: conflict.borrower || $t("detail.someone"),
        start: fmtDay($locale, conflict.start),
        end: fmtDay($locale, conflict.end),
      });
      return;
    }
    const db = await getLibraryDb();
    // A federated/hologram item lives in its owner's graph, not ours — book
    // against the source holon + key so the write lands on the real item, not a
    // fresh local copy.
    const ref = sourceRef(sel.item, String(sel.item.id));
    const holon = ref?.holon ?? $holonId;
    const key = ref?.key ?? String(sel.item.id);
    if (changingId) {
      const moved = await updateBookingDates(
        db,
        holon,
        key,
        changingId,
        { start: bookFrom, end: bookUntil },
        actor,
        { manage: canManage },
      );
      saving = false;
      if (moved.ok) {
        changingId = null;
        booking = false;
      } else if (moved.reason === "overlaps" && moved.conflict) {
        message = $t("detail.overlaps", {
          who: moved.conflict.borrower || $t("detail.someone"),
          start: fmtDay($locale, moved.conflict.start),
          end: fmtDay($locale, moved.conflict.end),
        });
      } else if (moved.reason === "invalid_range") {
        message = $t("detail.invalidRange");
      } else if (moved.reason === "forbidden") {
        message = $t("detail.onlyBorrowerChange");
      } else {
        message = $t("detail.bookFailed");
      }
      return;
    }
    const res = await bookItem(
      db,
      holon,
      key,
      actor,
      { start: bookFrom, end: bookUntil },
      // Where we're booking FROM. Core stamps the booking's origin when this
      // differs from the item's holon, so the owner sees a federated borrow.
      { actingHolon: $holonId, actingHolonName: $holonName || null },
    );
    saving = false;
    if (res.ok) {
      // Credits move on borrow everywhere (skipped by core for owners and
      // valueless items). No REA deps here — the bot alone emits REA events.
      if (res.item)
        await recordBorrowAccounting({ db }, holon, actor, res.item);
      closeDetail();
    } else if (res.reason === "overlaps" && res.conflict) {
      message = $t("detail.overlaps", {
        who: res.conflict.borrower || $t("detail.someone"),
        start: fmtDay($locale, res.conflict.start),
        end: fmtDay($locale, res.conflict.end),
      });
    } else if (res.reason === "invalid_range") {
      message = $t("detail.invalidRange");
    } else {
      message = $t("detail.bookFailed");
    }
  }

  async function returnThing() {
    if (!sel || sel.kind !== "thing" || !$holonId) return;
    const actor = borrowActor();
    if (!actor) return requestLogin();
    saving = true;
    message = "";
    const db = await getLibraryDb();
    const ref = sourceRef(sel.item, String(sel.item.id));
    const holon = ref?.holon ?? $holonId;
    const key = ref?.key ?? String(sel.item.id);
    const res = await returnItem(db, holon, key, actor, {
      manage: canManage,
    });
    saving = false;
    if (res.ok) {
      // Refund whoever borrowed it — an ambassador returning for them is not
      // the one who paid.
      if (res.item)
        await recordReturnAccounting(
          { db },
          holon,
          res.borrower ?? actor,
          res.item,
        );
      closeDetail();
    } else {
      message =
        res.reason === "forbidden"
          ? $t("detail.onlyBorrowerReturn")
          : $t("detail.returnFailed");
    }
  }

  // Whether there is a borrow of mine to bring back. Core decides whose it is
  // (the rule `returnItem` itself applies) — comparing ids here went wrong the
  // moment a Telegram id was a number on one side and text on the other.
  $: canReturn = !!(
    item &&
    $currentUser &&
    returnableBooking(item, borrowActor() ?? { id: "" }, clock)
  );

  // An ambassador of the item's holon may return or move SOMEONE ELSE'S booking —
  // the borrower who never pressed Return (core `library.manage`). Our
  // standing is this holon's, so a federated item (owned elsewhere) is left
  // to its own holon's ambassadors.
  $: ownHolonItem = !!(
    sel &&
    sel.kind === "thing" &&
    (sourceRef(sel.item, String(sel.item.id))?.holon ?? $holonId) === $holonId
  );
  $: canManage = ownHolonItem && may($standing, "library.manage");
  $: canReturnFor =
    !canReturn && canManage && status.state !== "available" && !!activeBooking;
  // The held booking's dates: its borrower, or an ambassador, may move them
  // (e.g. give a late borrower more time).
  $: canChangeDates = !!(
    activeBooking &&
    $currentUser &&
    (canManage ||
      actorMatchesBooking(activeBooking, borrowActor() ?? { id: "" }))
  );

  let changingId: string | null = null;

  function startChange() {
    if (!activeBooking) return;
    message = "";
    changingId = activeBooking.id;
    bStart = dayKey(activeBooking.start);
    bEnd = dayKey(activeBooking.end);
    bStartTime = timeOf(activeBooking.start);
    bEndTime = timeOf(activeBooking.end);
    booking = true;
  }
</script>

{#if sel}
  <Modal
    {tint}
    {holo}
    glow={srcGlow}
    {seed}
    footer={!!quest}
    on:close={closeDetail}
  >
    <svelte:fragment slot="corner">
      {#if editing && !isNew}<SaveState saver={autosave} />{/if}
    </svelte:fragment>
    {#if linkUrl && isThing && !editing}
      <button
        class="share"
        class:done={copied}
        on:click={copyLink}
        aria-label={$t("detail.copyLink")}
        title={$t(copied ? "detail.linkCopied" : "detail.copyLink")}
        >{#if copied}<Icon name="check" />{:else}<Icon
            name="link"
          />{/if}</button
      >
    {/if}
    {#if isThing && item}
      <!-- ── Library thing ─────────────────────────────────────────────── -->
      <!-- A thing's photo stands in for the type icon when it has one: the
           icon says "this is a tool", the photo says WHICH tool. Nothing in
           the kiosk writes `picture` on a library item yet — bot-created and
           federated items may carry one, so render it wherever it turns up. -->
      {#if itemPicture}
        <button
          class="hero-btn"
          on:click={() => openLightbox(itemPicture, item.id)}
          title={$t("detail.enlargePicture")}
          aria-label={$t("detail.enlargePicture")}
        >
          <img
            class="hero"
            src={pictureUrl(itemPicture)}
            alt={item.id}
            loading="lazy"
            on:error={hideImg}
          />
        </button>
      {:else}
        <div class="icon-big">{getItemIcon({ type: item.type })}</div>
      {/if}
      <h2>{item.id}</h2>
      <div class="chips">
        <span class="kind">{getTypeDisplayName(item.type)}</span>
        {#if srcName}
          <button
            type="button"
            class="srcchip"
            style="--src: {srcGlow}"
            title={$t("source.open", { name: srcName })}
            on:click={jumpToSource}><Icon name="swap" /> {srcName}</button
          >
        {/if}
      </div>

      {#if !editing}
        {#if item.description}<p class="desc">
            {@html linkify(item.description)}
          </p>{/if}
        <dl class="facts">
          <div>
            <dt>{$t("detail.status")}</dt>
            <dd>
              {#if activeBooking}
                {#if status.state === "overdue"}
                  {activeBooking.borrower
                    ? $t("detail.overdueWith", { who: activeBooking.borrower })
                    : $t("detail.overdue")}
                  · {$t("detail.dueWhen", {
                    when: fmtDay($locale, activeBooking.end),
                  })}
                {:else}
                  {activeBooking.borrower
                    ? $t("detail.outWith", { who: activeBooking.borrower })
                    : $t("detail.out")}
                  · {$t("detail.untilWhen", {
                    when: fmtDay($locale, activeBooking.end),
                  })}
                {/if}
                {#if bookingOriginLabel(activeBooking)}
                  <span class="viachip" title={$t("detail.viaHolonTitle")}
                    ><Icon name="swap" />
                    {bookingOriginLabel(activeBooking)}</span
                  >
                {/if}
              {:else}{$t("detail.availableCap")}{/if}
            </dd>
          </div>
          {#if item.value}
            <div>
              <dt>{$t("detail.value")}</dt>
              <dd>{item.value}</dd>
            </div>
          {/if}
          {#if upcomingBookings.length}
            <div>
              <dt>{$t("detail.booked")}</dt>
              <dd>
                {#each upcomingBookings as b (b.id)}
                  <span class="booking-line"
                    >{fmtSpan($locale, b)}{b.borrower
                      ? ` · ${b.borrower}`
                      : ""}{#if bookingOriginLabel(b)}<span
                        class="viachip"
                        title={$t("detail.viaHolonTitle")}
                        ><Icon name="swap" /> {bookingOriginLabel(b)}</span
                      >{/if}</span
                  >
                {/each}
              </dd>
            </div>
          {/if}
        </dl>

        {#if $isLoggedIn}
          {#if booking}
            <!-- Borrow for a chosen stretch — core's booking model: whole days
                 (inclusive), or by the clock once a time is set. Each edge is
                 the schedule editor's date + clock pair, so it wraps the same
                 way on a phone. -->
            <div class="when-row">
              <div class="edge">
                <span class="elab">{$t("detail.from")}</span>
                <div class="pair">
                  <input
                    type="date"
                    bind:value={bStart}
                    aria-label={$t("detail.bookFromDateAria")}
                  />
                  <input
                    class="clock"
                    type="time"
                    step="900"
                    bind:value={bStartTime}
                    on:change={onStartTime}
                    aria-label={$t("detail.bookFromTimeAria")}
                  />
                </div>
              </div>
              <div class="edge">
                <span class="elab">{$t("detail.until")}</span>
                <div class="pair">
                  <input
                    type="date"
                    bind:value={bEnd}
                    min={bStart}
                    aria-label={$t("detail.bookUntilDateAria")}
                  />
                  <input
                    class="clock"
                    type="time"
                    step="900"
                    bind:value={bEndTime}
                    disabled={!bStartTime}
                    aria-label={$t("detail.bookUntilTimeAria")}
                  />
                </div>
              </div>
            </div>
            <div class="lengths">
              {#each HOUR_CHIPS as c (c.hours)}
                <button
                  class="chip"
                  class:on={bookedHours === c.hours}
                  on:click={() => bookHours(c.hours)}>{$t(c.labelKey)}</button
                >
              {/each}
              {#each LENGTH_CHIPS as c (c.days)}
                <button
                  class="chip"
                  class:on={!bStartTime &&
                    bStart &&
                    bEnd === addDaysKey(bStart, c.days)}
                  on:click={() => bookDays(c.days)}>{$t(c.labelKey)}</button
                >
              {/each}
            </div>
            <div class="actions">
              <button
                class="primary"
                on:click={confirmBooking}
                disabled={saving || !bStart || !bEnd}
                >{saving
                  ? $t("detail.booking")
                  : changingId
                    ? $t("detail.saveDates")
                    : $t("detail.confirmBooking")}</button
              >
              <button class="ghost" on:click={() => (booking = false)}
                >{$t("common.cancel")}</button
              >
            </div>
          {:else}
            <div class="actions">
              <!-- Return whenever a borrow of mine is still open — running, or
                   past its time. Anyone can book around what is out; a thing
                   merely overdue is free to borrow. -->
              {#if canReturn}
                <button class="primary" on:click={returnThing} disabled={saving}
                  >{$t("detail.return")}</button
                >
              {:else if canReturnFor}
                <button class="primary" on:click={returnThing} disabled={saving}
                  >{$t("detail.returnFor", {
                    who: activeBooking?.borrower || $t("detail.someone"),
                  })}</button
                >
              {:else if status.state === "out"}
                <span class="note-line"
                  >{$t("detail.onLoanTo", {
                    who: activeBooking?.borrower ?? $t("detail.someone"),
                  })}</span
                >
              {/if}
              {#if status.state === "out"}
                <button class="ghost" on:click={startBooking} disabled={saving}
                  >{$t("detail.bookAhead")}</button
                >
              {:else}
                <button
                  class={canReturn || canReturnFor ? "ghost" : "primary"}
                  on:click={startBooking}
                  disabled={saving}>{$t("detail.borrow")}</button
                >
              {/if}
              {#if canChangeDates}
                <button class="ghost" on:click={startChange} disabled={saving}
                  >{$t("detail.changeDates")}</button
                >
              {/if}
              <button class="ghost" on:click={startEdit} disabled={saving}
                >{$t("detail.edit")}</button
              >
              {#if lockable || cardLocked}
                <button
                  class="ghost lockbtn"
                  class:on={cardLocked}
                  aria-expanded={lockOpen}
                  on:click={() => (lockOpen = !lockOpen)}
                  disabled={saving}
                  ><Icon name={cardLocked ? "lock" : "unlock"} />
                  {$t(cardLocked ? "detail.locked" : "detail.lock")}</button
                >
              {/if}
              {#if canModerate}
                <button class="ghost" on:click={reportCard}
                  ><Icon name="flag" /> {$t("mod.report")}</button
                >
                {#if modAuthor}
                  <button class="ghost" on:click={blockAuthor}
                    ><Icon name="block" /> {$t("mod.block")}</button
                  >
                {/if}
              {/if}
            </div>
          {/if}
        {:else}
          <div class="actions">
            <button class="primary" on:click={requestLogin}
              >{$t("detail.loginBorrowEdit")}</button
            >
          </div>
        {/if}
      {:else}
        <!-- edit thing: what it is first, then how it is filed and what it
             is worth, side by side. Saves as it is edited. -->
        <section class="grp first">
          <label
            >{$t("detail.description")}
            <textarea bind:value={fDescription} rows="3"></textarea>
          </label>
        </section>
        <section class="grp duo">
          <label
            >{$t("detail.category")}
            {#if addingThingType}
              <input
                type="text"
                bind:value={fType}
                placeholder={$t("detail.newCategoryPlaceholder")}
              />
              <button
                type="button"
                class="link-btn"
                on:click={() => {
                  addingThingType = false;
                  fType = "other";
                }}>{$t("detail.pickFromList")}</button
              >
            {:else}
              <select value={fType} on:change={onThingTypeSelect}>
                {#each thingTypeOptions as opt (opt)}
                  <option value={opt}
                    >{getItemIcon({ type: opt })}
                    {getTypeDisplayName(opt)}</option
                  >
                {/each}
                <option value={NEW_CATEGORY}
                  >＋ {$t("detail.newCategory")}</option
                >
              </select>
            {/if}
          </label>
          <label
            >{$t("detail.value")}
            <input type="number" bind:value={fValue} min="0" />
          </label>
        </section>
        <div class="actions">
          <button class="primary" on:click={doneEditing} disabled={saving}
            >{$t("common.done")}</button
          >
        </div>
      {/if}
    {:else if quest}
      <!-- ── Calendar event / task ─────────────────────────────────────────
           One surface, read and edited in place. Order follows how a card is
           read: what (title), when, where, the story (description), who,
           the steps, then the conversation. The decisions sit in the footer. -->
      {#if quest.picture}
        <button
          class="hero-btn"
          on:click={() => openLightbox(quest.picture, quest.title)}
          title={$t("detail.enlargePicture")}
          aria-label={$t("detail.enlargePicture")}
        >
          <img
            class="hero"
            src={pictureUrl(quest.picture)}
            alt={quest.title}
            loading="lazy"
            on:error={hideImg}
          />
        </button>
      {/if}
      {#if quest.category || srcName || isNew || quest.dueDate || (quest.priority && quest.priority !== "none")}
        <div class="chips">
          {#if isNew}<span class="kind">{$t("detail.newCard")}</span
            >{:else if quest.category}<span class="kind">{quest.category}</span
            >{/if}
          {#if quest.priority && quest.priority !== "none"}<span class="kind"
              >{$t(PRIORITY_KEYS[taskPriority(quest)])}</span
            >{/if}
          {#if quest.dueDate}<span class="kind"
              >{$t("tasks.dueOn", {
                date: String(quest.dueDate).slice(0, 10),
              })}</span
            >{/if}
          {#if srcName}
            <button
              type="button"
              class="srcchip"
              style="--src: {srcGlow}"
              title={$t("source.open", { name: srcName })}
              on:click={jumpToSource}><Icon name="swap" /> {srcName}</button
            >
          {/if}
        </div>
      {/if}

      <!-- The title, set as the headline whether read or typed. -->
      <div class="headline">
        {#if canEdit}
          <InlineText
            bind:value={fTitle}
            variant="title"
            placeholder={$t("detail.titlePlaceholder")}
            ariaLabel={$t("detail.title")}
            autofocus={isNew && !fTitle}
          />
        {:else}
          <h2>{@html linkify(quest.title)}</h2>
        {/if}
      </div>

      <!-- When and where: a line each. For an editor they open the details
           drawer — tapping the date is how you change it. -->
      {#if canEdit}
        <button
          type="button"
          class="line whenbtn"
          class:done={occurrenceDone}
          class:placeholder={!fDate}
          aria-expanded={detailsOpen}
          aria-controls="card-details"
          on:click={() => (detailsOpen = !detailsOpen)}
        >
          <Icon name="calendar" />
          <span class="line-text">
            {#if scheduleSummary}
              {scheduleSummary}{#if effectiveFrequency}{" · "}<Icon
                  name="repeat"
                />
                {freqLabel(effectiveFrequency)}{/if}
            {:else}
              {$t("detail.addDate")}
            {/if}
          </span>
          <Icon name={detailsOpen ? "chevron-up" : "chevron-down"} />
        </button>
        {#if fLocation && !detailsOpen}
          <p class="line where"><Icon name="pin" /> <span>{fLocation}</span></p>
        {/if}
      {:else}
        <p class="line when" class:done={occurrenceDone}>
          <Icon name="calendar" /> <span>{whenText($locale)}</span>
        </p>
        {#if frequency}
          <p class="repeats">
            {repeatsText($locale)}{#if occurrenceDone}{" · "}{$t(
                "detail.occurrenceDone",
              )}{/if}
          </p>
        {/if}
        {#if quest.location}<p class="line where">
            <Icon name="pin" /> <span>{quest.location}</span>
          </p>{/if}
      {/if}

      {#if canEdit && detailsOpen}
        <!-- ── Details drawer ──────────────────────────────────────────────
             Everything about a card that is not its text or its people:
             when (and so whether it is an event, and whether it repeats),
             what it is filed under, where it happens. Saves as it is edited;
             a new card waits for Create. -->
        <section class="drawer" id="card-details">
          <div class="when-row">
            <div class="edge">
              <span class="elab">{$t("detail.starts")}</span>
              <div class="pair">
                <input
                  type="date"
                  bind:value={fDate}
                  aria-label={$t("detail.startDateAria")}
                />
                <input
                  class="clock"
                  type="time"
                  bind:value={fTime}
                  aria-label={$t("detail.startTimeAria")}
                />
              </div>
            </div>
            <div class="edge">
              <span class="elab">{$t("detail.ends")}</span>
              <div class="pair">
                <input
                  type="date"
                  bind:value={fEndDate}
                  min={fDate}
                  disabled={!fDate}
                  aria-label={$t("detail.endDateAria")}
                />
                <input
                  class="clock"
                  type="time"
                  bind:value={fEndTime}
                  disabled={!fTime}
                  aria-label={$t("detail.endTimeAria")}
                />
              </div>
            </div>
          </div>

          {#if !fDate}
            <!-- Kind and cadence both count from a date; until there is one
                 they are a single line saying so, not a wall of grey chips. -->
            <p class="kind-hint">{$t("detail.dateUnlocks")}</p>
          {:else}
            {#if isAgendaQuest(quest)}
              <div
                class="kind-edit"
                role="radiogroup"
                aria-label={$t("detail.kind")}
              >
                <span class="elab">{$t("detail.kind")}</span>
                <div class="freq-chips">
                  <button
                    type="button"
                    class="chip"
                    class:on={effectiveKind === "task"}
                    role="radio"
                    aria-checked={effectiveKind === "task"}
                    on:click={() => (fKind = "task")}
                    >{$t("detail.kindTask")}</button
                  >
                  <button
                    type="button"
                    class="chip"
                    class:on={effectiveKind === "event"}
                    role="radio"
                    aria-checked={effectiveKind === "event"}
                    on:click={() => (fKind = "event")}
                    >{$t("detail.kindEvent")}</button
                  >
                </div>
                <p class="kind-hint">
                  {effectiveKind === "event"
                    ? $t("detail.kindEventHint")
                    : $t("detail.kindTaskHint")}
                </p>
              </div>
            {/if}
            <div
              class="freq"
              role="radiogroup"
              aria-label={$t("detail.repeats")}
            >
              <span class="elab"
                ><Icon name="repeat" /> {$t("detail.repeats")}</span
              >
              <div class="freq-chips">
                <button
                  type="button"
                  class="chip"
                  class:on={effectiveFrequency === null}
                  role="radio"
                  aria-checked={effectiveFrequency === null}
                  on:click={() => (fFrequency = null)}>{freqLabel(null)}</button
                >
                {#each QUEST_FREQUENCIES as f (f)}
                  <button
                    type="button"
                    class="chip"
                    class:on={effectiveFrequency === f}
                    role="radio"
                    aria-checked={effectiveFrequency === f}
                    on:click={() => (fFrequency = f)}>{freqLabel(f)}</button
                  >
                {/each}
              </div>
            </div>
          {/if}

          <div class="duo">
            <label
              >{$t("detail.category")}
              {#if addingCategory}
                <input
                  type="text"
                  bind:value={fCategory}
                  placeholder={$t("detail.newCategoryPlaceholder")}
                />
                <button
                  type="button"
                  class="link-btn"
                  on:click={() => {
                    addingCategory = false;
                    fCategory = "";
                  }}>{$t("detail.pickFromList")}</button
                >
              {:else}
                <select value={fCategory} on:change={onCategorySelect}>
                  <option value="">{$t("detail.noCategory")}</option>
                  {#each categoryOptions as opt}
                    <option value={opt}>{opt}</option>
                  {/each}
                  <option value={NEW_CATEGORY}
                    >＋ {$t("detail.newCategory")}</option
                  >
                </select>
              {/if}
            </label>
            <label
              >{$t("detail.location")}
              <input
                type="text"
                bind:value={fLocation}
                placeholder={$t("detail.locationPlaceholder")}
              />
            </label>
            <label
              >{$t("detail.priority")}
              <select bind:value={fPriority}>
                {#each TASK_PRIORITIES as p}
                  <option value={p}>{$t(PRIORITY_KEYS[p])}</option>
                {/each}
              </select>
            </label>
            <label
              >{$t("detail.dueDate")}
              <input type="date" bind:value={fDueDate} />
            </label>
          </div>
        </section>
      {/if}

      <!-- When the card was added, and by whom — for everyone, read-only. -->
      {#if !isNew && createdAt}
        <p class="added">
          {initiatorName
            ? $t("detail.addedBy", {
                date: createdAt.toLocaleDateString($locale, ADDED_DAY),
                name: initiatorName,
              })
            : $t("detail.added", {
                date: createdAt.toLocaleDateString($locale, ADDED_DAY),
              })}
        </p>
      {/if}

      <!-- The story: running text, typed where it is read. -->
      {#if canEdit}
        <div class="story">
          <InlineText
            bind:value={fDescription}
            variant="body"
            placeholder={$t("detail.addDescription")}
            ariaLabel={$t("detail.description")}
          />
        </div>
      {:else if quest.description}
        <p class="desc">{@html linkify(quest.description)}</p>
      {/if}

      <!-- ── People ────────────────────────────────────────────────────────
           The hosts of an event (they get the credit), then everyone taking
           part. For an editor each is a roster whose "+" picks several
           people at once; a visitor sees the chips. -->
      {#if canEdit ? effectiveKind === "event" : hostPeople.length > 0}
        <section class="sec">
          <div class="sec-h">
            <span class="elab"><Icon name="crown" /> {$t("detail.hosts")}</span>
          </div>
          {#if canEdit}
            <PeoplePicker
              bind:people={fHosts}
              addLabel={$t("detail.addHost")}
              removeLabel={(name) => $t("detail.removeHost", { name })}
            />
          {:else}
            <ul class="people">
              {#each hostPeople as p (p.id)}
                <li class="person">
                  <span class="pav">
                    <span class="pini">{avatarInitial(p.name)}</span>
                    <img
                      src={avatarUrl(p.id)}
                      alt=""
                      loading="lazy"
                      on:error={hideImg}
                      on:load={showImg}
                    />
                  </span>
                  <span class="pname">{p.name}</span>
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      {/if}

      {#if canEdit || people.length}
        <section class="sec">
          <div class="sec-h">
            <span class="elab"
              ><Icon name="users" />
              {canEdit
                ? $t("detail.participantsLabel")
                : $t("detail.participants", { n: people.length })}</span
            >
            {#if canEdit && fParticipants.length}
              <span class="sec-n">{fParticipants.length}</span>
            {/if}
          </div>
          {#if canEdit}
            <PeoplePicker
              bind:people={fParticipants}
              addLabel={$t("detail.addParticipant")}
              removeLabel={(name) => $t("detail.removeParticipant", { name })}
            />
          {:else}
            <ul class="people">
              {#each people as p (p.id)}
                <li class="person">
                  <span class="pav">
                    <span class="pini">{avatarInitial(p.name)}</span>
                    <img
                      src={avatarUrl(p.id)}
                      alt=""
                      loading="lazy"
                      on:error={hideImg}
                      on:load={showImg}
                    />
                  </span>
                  <span class="pname">{p.name}</span>
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      {/if}

      <!-- ── Steps ─────────────────────────────────────────────────────────
           The sub-tasks this card waits on. Each row opens its own card; a
           typed line becomes a new step wired to this one; the spark asks
           the AI for a proposal, which lands as a draft to prune first. -->
      {#if canSteps || steps.length}
        <section class="sec">
          <div class="sec-h">
            <span class="elab"><Icon name="graph" /> {$t("detail.steps")}</span>
            {#if steps.length}
              <span class="sec-n"
                >{$t("detail.stepsOpen", {
                  open: openSteps,
                  n: steps.length,
                })}</span
              >
            {/if}
            {#if canSteps && canBreakdown && breakdownSteps === null}
              <button
                type="button"
                class="spark"
                on:click={requestBreakdown}
                disabled={saving || breakingDown}
                title={$t("detail.breakdownTitle")}
                aria-label={$t("detail.breakdownTitle")}
                ><Icon name="sparkles" />
                <span
                  >{breakingDown
                    ? $t("detail.breakingDown")
                    : $t("detail.suggestSteps")}</span
                ></button
              >
            {/if}
          </div>
          {#if steps.length}
            <ul class="steps">
              {#each steps as step (step.id)}
                <li>
                  <button
                    type="button"
                    class="step"
                    class:settled={isQuestSettled(step)}
                    on:click={() => openStep(step)}
                  >
                    <span class="step-dot" aria-hidden="true"
                      >{#if isQuestSettled(step)}<Icon
                          name="check"
                        />{/if}</span
                    >
                    <span class="step-title">{step.title}</span>
                    <Icon name="chevron-right" />
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
          {#if canSteps}
            <div class="step-add">
              <Icon name="plus" />
              <input
                type="text"
                placeholder={$t("detail.addStepPlaceholder")}
                bind:value={newStepTitle}
                aria-label={$t("detail.addStep")}
                enterkeyhint="done"
                disabled={saving}
                on:keydown={(e) => e.key === "Enter" && void addStep()}
              />
              {#if newStepTitle.trim()}
                <button
                  type="button"
                  class="step-go"
                  on:click={addStep}
                  disabled={saving}>{$t("tasks.add")}</button
                >
              {/if}
            </div>
          {/if}

          {#if breakdownSteps !== null}
            <div class="breakdown">
              <p class="bd-head">{$t("detail.proposedSteps")}</p>
              {#if breakdownInfo}
                <p class="bd-note">
                  {$t("detail.notBrokenDown", { reason: breakdownInfo })}
                </p>
              {:else if breakdownReasoning}
                <p class="bd-note">{breakdownReasoning}</p>
              {/if}
              {#if breakdownSteps.length > 0}
                <ul class="bd-steps">
                  {#each breakdownSteps as step, i (step.title + i)}
                    <li>
                      <span class="bd-num">{i + 1}.</span>
                      <div class="bd-body">
                        <span class="bd-title">{step.title}</span>
                        {#if step.category && step.category !== (quest?.category || "")}
                          <span class="bd-tag">{step.category}</span>
                        {/if}
                        {#if stepReuseTitle(step)}
                          <span class="bd-tag"
                            >{$t("detail.reuses", {
                              title: stepReuseTitle(step),
                            })}</span
                          >
                        {/if}
                        {#if stepDepsLabel(step)}
                          <span class="bd-tag"
                            >{$t("detail.after", {
                              deps: stepDepsLabel(step),
                            })}</span
                          >
                        {/if}
                        {#if step.description}
                          <p class="bd-desc">{step.description}</p>
                        {/if}
                      </div>
                      <button
                        class="bd-x"
                        on:click={() => removeBreakdownStep(i)}
                        aria-label={$t("detail.removeStepAria", {
                          n: i + 1,
                          title: step.title,
                        })}
                        title={$t("detail.removeStep")}
                        ><Icon name="close" /></button
                      >
                    </li>
                  {/each}
                </ul>
              {/if}
              <div class="bd-add">
                <input
                  type="text"
                  placeholder={$t("detail.addOwnStepPlaceholder")}
                  bind:value={newStepTitle}
                  on:keydown={(e) => e.key === "Enter" && addBreakdownStep()}
                />
                <button
                  class="ghost bd-add-btn"
                  on:click={addBreakdownStep}
                  disabled={!newStepTitle.trim()}>{$t("tasks.add")}</button
                >
              </div>
              {#each breakdownPreview?.warnings ?? [] as warning}
                <p class="bd-warn"><Icon name="warning" /> {warning}</p>
              {/each}
              <div class="actions">
                {#if breakdownPreview && (breakdownPreview.newQuests.length > 0 || breakdownPreview.reusedExistingIds.length > 0)}
                  <button
                    class="primary"
                    on:click={confirmBreakdown}
                    disabled={saving}
                    >{saving
                      ? $t("detail.creating")
                      : $t("detail.createSteps", {
                          n: breakdownPreview.newQuests.length,
                        })}</button
                  >
                {/if}
                <button
                  class="ghost"
                  on:click={requestBreakdown}
                  disabled={breakingDown}
                  >{#if breakingDown}{$t("detail.regenerating")}{:else}<Icon
                      name="repeat"
                    />
                    {$t("detail.regenerate")}{/if}</button
                >
                <button class="ghost" on:click={cancelBreakdown}
                  >{$t("common.cancel")}</button
                >
              </div>
            </div>
          {/if}
        </section>
      {/if}

      {#if quest && quest.type === "proposal" && $holonId}
        <!-- A proposal is decided by signed ballots on the votes log, not
             by who joined it: the fold is core's, this only renders it. -->
        <ProposalVote holonId={$holonId} proposalId={String(quest.id)} />
      {/if}

      {#if chatRef && chatOpen}
        {#key `${chatRef.holon}|${chatRef.key}`}
          <TaskChat id="task-chat" ref={chatRef} />
        {/key}
      {/if}

      {#if chatRef && !$isLoggedIn}
        <!-- Open to visitors too: reading the chat and the board needs
             only what reading the card does. -->
        <div class="actions links">
          {#if boardHref}
            <a
              class="ghost linkbtn"
              href={boardHref}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="whiteboard" />
              <span>{$t("detail.board")}</span>
              <Icon name="external" />
            </a>
          {/if}
          <button
            class="ghost linkbtn"
            class:on={chatOpen}
            aria-expanded={chatOpen}
            aria-controls="task-chat"
            on:click={() => (chatOpen = !chatOpen)}
          >
            <Icon name="chat" />
            <span>{$t("detail.chat")}</span>
          </button>
        </div>
      {/if}
    {/if}

    {#if lockOpen && $holonId && lockId}
      <div class="lockbox">
        <AudienceEditor
          scope={{ holon: $holonId, lens: lockLens, item: lockId }}
          on:change={onAudienceChange}
        />
      </div>
    {/if}

    {#if message}<p class="msg">{message}</p>{/if}
    <svelte:fragment slot="footer">
      {#if quest}
        {#if !$isLoggedIn}
          <div class="deck">
            <button class="primary" on:click={requestLogin}
              >{$t("detail.loginEdit")}</button
            >
          </div>
        {:else if isNew}
          <div class="deck two">
            <button class="ghost" on:click={closeDetail}
              >{$t("common.cancel")}</button
            >
            <button
              class="primary"
              on:click={saveQuest}
              disabled={saving || !fTitle.trim()}
              >{saving ? $t("rolesv.saving") : $t("detail.create")}</button
            >
          </div>
        {:else}
          <!-- The three things most people come to do, side by side; the
               one that ends the card is the only filled button. -->
          <div class="deck">
            <button
              class="ghost toggle"
              class:on={amParticipant}
              on:click={joinQuest}
              disabled={saving}
              aria-pressed={amParticipant}
              title={amParticipant ? $t("detail.leaveTitle") : undefined}
              >{#if amParticipant}<Icon name="check" />
                {$t("detail.joined")}{:else}<Icon name="plus" />
                {$t("swipe.joinTitle")}{/if}</button
            >
            <button
              class="ghost toggle appreciate"
              class:on={amAppreciating}
              on:click={appreciate}
              disabled={saving}
              aria-pressed={amAppreciating}
              >{#if amAppreciating}<Icon name="heart" />{:else}<Icon
                  name="heart-outline"
                />{/if}
              {appreciationCount
                ? appreciationCount
                : $t("tasks.appreciate")}</button
            >
            {#if occurrenceWhen}
              <!-- Opened from one date of a repeating series: done means done
                   THIS time. The series lives on. -->
              <button
                class={occurrenceDone ? "ghost" : "primary"}
                on:click={toggleOccurrence}
                disabled={saving}
                ><Icon name={occurrenceDone ? "undo" : "check"} />
                {$t(
                  occurrenceDone
                    ? "detail.undoDoneOnce"
                    : "detail.markDoneOnce",
                )}</button
              >
            {:else if quest.status !== "completed"}
              <button class="primary" on:click={completeQuest} disabled={saving}
                ><Icon name="check" /> {$t("detail.done")}</button
              >
            {:else}
              <span class="completed"
                ><Icon name="check" /> {$t("detail.completed")}</span
              >
            {/if}
          </div>
          <!-- Everything else about the card, as one row of small tools. -->
          <div class="tools">
            <button
              type="button"
              class="tool"
              class:on={detailsOpen}
              aria-expanded={detailsOpen}
              aria-controls="card-details"
              on:click={() => (detailsOpen = !detailsOpen)}
              ><Icon name="sliders" /><span>{$t("detail.details")}</span
              ></button
            >
            {#if chatRef}
              <button
                type="button"
                class="tool"
                class:on={chatOpen}
                aria-expanded={chatOpen}
                aria-controls="task-chat"
                on:click={() => (chatOpen = !chatOpen)}
                ><Icon name="chat" /><span>{$t("detail.chat")}</span></button
              >
              {#if boardHref}
                <a
                  class="tool"
                  href={boardHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  ><Icon name="whiteboard" /><span
                    >{$t("detail.boardShort")}</span
                  ></a
                >
              {:else}
                <button
                  type="button"
                  class="tool"
                  on:click={startBoard}
                  disabled={boardBusy}
                  title={$t("detail.boardStart")}
                  ><Icon name="whiteboard" /><span
                    >{$t("detail.boardShort")}</span
                  ></button
                >
              {/if}
            {/if}
            {#if linkUrl}
              <button
                type="button"
                class="tool"
                class:on={copied}
                on:click={copyLink}
                title={$t(copied ? "detail.linkCopied" : "detail.copyLink")}
                ><Icon name={copied ? "check" : "link"} /><span
                  >{$t(copied ? "detail.copied" : "detail.link")}</span
                ></button
              >
            {/if}
            {#if lockable || cardLocked}
              <button
                type="button"
                class="tool"
                class:on={cardLocked}
                aria-expanded={lockOpen}
                on:click={() => (lockOpen = !lockOpen)}
                disabled={saving}
                ><Icon name={cardLocked ? "lock" : "unlock"} /><span
                  >{$t(cardLocked ? "detail.locked" : "detail.lock")}</span
                ></button
              >
            {/if}
            {#if canModerate}
              <button
                type="button"
                class="tool"
                on:click={reportCard}
                data-testid="report-card"
                ><Icon name="flag" /><span>{$t("mod.report")}</span></button
              >
              {#if modAuthor}
                <button
                  type="button"
                  class="tool"
                  on:click={blockAuthor}
                  data-testid="block-author"
                  ><Icon name="block" /><span>{$t("mod.block")}</span></button
                >
              {/if}
            {/if}
            <button
              type="button"
              class="tool danger"
              on:click={deleteQuest}
              disabled={saving}
              ><Icon name="trash" /><span>{$t("tasks.delete")}</span></button
            >
          </div>
        {/if}
      {/if}
    </svelte:fragment>
  </Modal>
{/if}

<!-- Escape is claimed in the capture phase so it never reaches Modal's own
     window listener while the photo is up (both listen on window). -->
<svelte:window on:keydown|capture={onLightboxKey} />

{#if lightbox}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="lightbox"
    role="dialog"
    aria-modal="true"
    tabindex="-1"
    aria-label={lightbox.alt}
    on:click={() => (lightbox = null)}
  >
    <img src={lightbox.src} alt={lightbox.alt} />
    <button
      class="lb-x"
      on:click={() => (lightbox = null)}
      aria-label={$t("common.close")}><Icon name="close" /></button
    >
  </div>
{/if}

{#if celebrate}
  <Confetti />
{/if}

<style>
  h2 {
    margin: 0.2rem 0 0.4rem;
    font-size: 1.55rem;
    line-height: 1.18;
    color: var(--ink);
    word-break: break-word;
  }
  h2 :global(a) {
    color: var(--teal-ink);
    text-decoration: underline;
    overflow-wrap: anywhere;
  }
  .hero-btn {
    display: block;
    width: 100%;
    padding: 0;
    margin: 0 0 0.7rem;
    background: none;
    border: 0;
    cursor: zoom-in;
  }
  /* Whole picture, not a crop of it: phone photos arrive portrait, and a
     `cover` banner showed a band across the middle of one. Sized by height so
     a tall photo keeps its shape and centres instead of letterboxing. */
  .hero {
    display: block;
    max-width: 100%;
    max-height: 42dvh;
    width: auto;
    height: auto;
    margin: 0 auto;
    border-radius: 14px;
    background: rgba(0, 0, 0, 0.05);
  }
  .lightbox {
    position: fixed;
    inset: 0;
    z-index: 60; /* above Modal's backdrop (50) */
    display: grid;
    place-items: center;
    padding: 1.2rem;
    background: rgba(12, 20, 19, 0.88);
    animation: kiosk-fade 0.18s ease both;
    cursor: zoom-out;
  }
  .lightbox img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    border-radius: 10px;
  }
  .lb-x {
    position: absolute;
    top: 1rem;
    right: 1rem;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    font-size: 1.1rem;
    color: #fff;
    background: rgba(255, 255, 255, 0.18);
    display: grid;
    place-items: center;
  }
  .kind {
    display: inline-block;
    font-size: 0.74rem;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--teal-ink);
  }
  .chips {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  /* Copy-link, mirroring Modal's own ✕ on the opposite corner. */
  .share {
    position: absolute;
    top: 0.8rem;
    left: 0.8rem;
    z-index: 2;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    font-size: 1.1rem;
    color: var(--ink-soft);
    background: var(--glass);
    display: grid;
    place-items: center;
  }
  .share.done {
    color: var(--teal-ink);
  }
  /* Where a foreign card came from — coloured with the source holon's glow
     hue, matching the wall's source chips and the hologram projection. */
  .srcchip {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    font-size: 0.74rem;
    font-weight: 800;
    letter-spacing: 0.04em;
    padding: 0.12rem 0.55rem;
    border-radius: 999px;
    color: var(--src, var(--teal-deep));
    border: 1px solid
      color-mix(in srgb, var(--src, var(--teal)) 55%, transparent);
    background: color-mix(in srgb, var(--src, var(--teal)) 12%, transparent);
  }
  /* Origin of a FEDERATED booking, shown inline next to the borrower. Reads as
     a quieter sibling of `.srcchip` (which marks a federated ITEM): this one is
     about where the borrow came from, not where the item lives. */
  .viachip {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    margin-left: 0.4rem;
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.03em;
    padding: 0.05rem 0.45rem;
    border-radius: 999px;
    white-space: nowrap;
    color: var(--teal-ink);
    border: 1px solid color-mix(in srgb, var(--teal) 45%, transparent);
    background: color-mix(in srgb, var(--teal) 10%, transparent);
  }
  .icon-big {
    font-size: 3rem;
    line-height: 1;
  }
  .when {
    font-weight: 700;
    color: var(--ink);
    margin: 0 0 0.5rem;
  }
  /* An occurrence already ticked off reads as such at a glance. */
  .when.done {
    text-decoration: line-through;
    opacity: 0.7;
  }
  .added {
    color: var(--ink-soft);
    font-size: 0.85rem;
    margin: 0 0 0.5rem;
  }
  .repeats {
    color: var(--ink-soft);
    font-weight: 600;
    margin: -0.2rem 0 0.5rem;
  }
  .where {
    color: var(--ink-soft);
    margin: 0 0 0.5rem;
  }

  /* Participant chips: photo (initials fallback) + name. */
  .people {
    list-style: none;
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
    margin: 0 0 0.6rem;
    padding: 0;
  }
  .person {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    padding: 0.25rem 0.7rem 0.25rem 0.3rem;
    border-radius: 999px;
    background: var(--glass);
    font-weight: 700;
    color: var(--ink);
    font-size: 0.92rem;
  }
  .pav {
    position: relative;
    width: 1.7rem;
    height: 1.7rem;
    border-radius: 50%;
    overflow: hidden;
    background: var(--teal);
    display: grid;
    place-items: center;
    flex: 0 0 auto;
  }
  .pini {
    font-size: 0.72rem;
    font-weight: 800;
    color: #fff;
  }
  .pav img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .pname {
    max-width: 11rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .desc {
    color: var(--ink-soft);
    line-height: 1.55;
    margin: 0.6rem 0 0.4rem;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .desc :global(a) {
    color: var(--teal-ink);
    text-decoration: underline;
    overflow-wrap: anywhere;
  }
  .desc :global(a:active) {
    opacity: 0.7;
  }
  .facts {
    display: flex;
    gap: 1.6rem;
    margin: 0.8rem 0 0.2rem;
  }
  .facts dt {
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    font-weight: 700;
  }
  .facts dd {
    margin: 0.1rem 0 0;
    font-weight: 700;
    color: var(--ink);
  }
  .note-line {
    color: var(--ink-soft);
    font-weight: 600;
    align-self: center;
  }
  .booking-line {
    display: block;
    font-weight: 600;
    color: var(--ink-soft);
    white-space: nowrap;
  }
  /* Quick loan-length chips under the booking date range. */
  .lengths {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
    margin-top: 0.7rem;
  }
  .chip {
    min-height: 40px;
    padding: 0 0.95rem;
    border-radius: 999px;
    font-weight: 700;
    font-size: 0.92rem;
    color: var(--teal-ink);
    background: var(--card);
    border: 1.5px solid var(--line);
  }
  .chip.on {
    background: var(--teal);
    border-color: var(--teal);
    color: var(--on-teal);
  }

  label {
    display: block;
    font-size: 0.78rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
    margin-top: 0.9rem;
  }
  input,
  textarea,
  select {
    display: block;
    width: 100%;
    margin-top: 0.3rem;
    padding: 0.7rem 0.8rem;
    font-size: 1rem;
    font-family: inherit;
    color: var(--ink);
    background: var(--card);
    border: 1.5px solid var(--line);
    border-radius: 12px;
    text-transform: none;
    letter-spacing: 0;
  }
  input:focus,
  textarea:focus,
  select:focus {
    outline: none;
    border-color: var(--teal);
  }
  textarea {
    resize: vertical;
  }

  /* ── When it starts / when it ends ───────────────────────────────────────
     Two edges side by side, each a small label over a date + clock pair. No
     panel, no accent grounds: the inputs carry the same surfaces as every
     other field, so the row reads correctly in both skins. Each control can
     shrink (min-width: 0 — native date/time controls keep an intrinsic width
     and would otherwise overflow) and the pair wraps on a narrow dialog. */
  .when-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.8rem;
    margin-top: 0.9rem;
  }
  .edge {
    flex: 1 1 14rem;
    min-width: 0;
  }
  .elab {
    display: block;
    font-size: 0.78rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
  }
  .pair {
    display: flex;
    gap: 0.4rem;
  }
  .pair input {
    flex: 1 1 6rem;
    min-width: 0;
    box-sizing: border-box;
  }
  .pair .clock {
    flex: 0 1 6.5rem;
  }
  .pair input:disabled {
    opacity: 0.45;
  }
  /* The cadence chips under the schedule — the booking sheet's chips, one
     row that wraps, greyed out while the card has no date to count from. */
  .freq {
    margin-top: 0.9rem;
  }
  /* The task/event switch, above the cadence and sharing its chip row. Its
     own class: `.kind` is the view's uppercase badge, and the hint inside
     this switch must not read as one. */
  .kind-edit {
    margin-top: 0.9rem;
  }
  /* The edit form's groups — what, when, who, where — each set off from the
     last by a hairline, so a long form scans as four short ones. */
  .grp {
    margin-top: 1.1rem;
    padding-top: 0.2rem;
    border-top: 1px solid var(--line);
  }
  .grp.first {
    margin-top: 0;
    padding-top: 0;
    border-top: none;
  }
  /* Two short fields side by side; one above the other on a phone. */
  .grp.duo {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
    column-gap: 0.8rem;
  }
  .kind-hint {
    margin: 0.35rem 0 0;
    font-size: 0.8rem;
    color: var(--muted);
  }
  .freq-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
    margin-top: 0.35rem;
  }
  .chip:disabled {
    opacity: 0.45;
  }

  /* "Pick from list" escape hatch under the new-category input. */
  .link-btn {
    display: inline;
    width: auto;
    margin-top: 0.4rem;
    padding: 0;
    background: none;
    border: none;
    color: var(--teal-ink);
    font-size: 0.8rem;
    font-weight: 700;
    cursor: pointer;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
    margin-top: 1.3rem;
  }
  /* Lock one card: who may read it. */
  .lockbox {
    margin-top: 1rem;
    padding: 0.8rem 0.9rem;
    border-radius: 14px;
    background: var(--glass);
  }
  .ghost.on {
    border-color: var(--teal-deep);
    color: var(--teal-ink);
  }
  /* Chat and whiteboard: icon + label, the board link an anchor. */
  .linkbtn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.45rem;
    padding: 0 1rem;
    text-decoration: none;
  }
  /* The lock is always the last thing on the row, flush right. */
  .actions .lockbtn {
    flex: 0 0 auto;
    min-width: 0;
    margin-left: auto;
  }
  .primary,
  .ghost {
    flex: 1;
    min-width: 8rem;
    min-height: 52px;
    border-radius: 14px;
    font-size: 1rem;
    font-weight: 700;
    transition: transform 0.1s ease;
  }
  .primary {
    background: var(--teal);
    color: var(--on-teal);
    box-shadow: var(--shadow-soft);
  }
  .ghost {
    background: var(--ghost);
    color: var(--ink);
  }
  .danger {
    color: var(--danger);
    background: rgba(192, 57, 43, 0.1);
  }
  .danger:active {
    transform: scale(0.97);
  }
  .primary:active,
  .ghost:active {
    transform: scale(0.97);
  }
  .primary:disabled {
    opacity: 0.6;
  }
  .appreciate.on {
    background: var(--note-coral);
    color: var(--danger);
  }
  .msg {
    margin-top: 0.9rem;
    color: var(--danger);
    font-weight: 600;
    text-align: center;
  }

  /* AI breakdown panel: the proposed-steps draft under the action row. */
  .breakdown {
    margin-top: 1rem;
    padding: 0.9rem 1rem;
    border: 1.5px solid var(--line);
    border-radius: 14px;
    background: var(--glass);
  }
  .bd-head {
    margin: 0 0 0.4rem;
    font-size: 0.74rem;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--teal-ink);
  }
  .bd-note {
    margin: 0 0 0.5rem;
    color: var(--ink-soft);
    font-size: 0.9rem;
    font-style: italic;
  }
  .bd-steps {
    list-style: none;
    margin: 0 0 0.6rem;
    padding: 0;
    display: grid;
    gap: 0.45rem;
  }
  .bd-steps li {
    display: flex;
    align-items: flex-start;
    gap: 0.5rem;
  }
  .bd-num {
    color: var(--muted);
    font-weight: 700;
  }
  .bd-body {
    flex: 1;
    min-width: 0;
    color: var(--ink);
    word-break: break-word;
  }
  .bd-title {
    font-weight: 700;
  }
  .bd-tag {
    margin-left: 0.35rem;
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--teal-ink);
  }
  .bd-desc {
    margin: 0.15rem 0 0;
    font-size: 0.85rem;
    color: var(--ink-soft);
  }
  .bd-x {
    flex: 0 0 auto;
    min-width: 2.3rem;
    min-height: 2.3rem;
    border-radius: 10px;
    background: rgba(192, 57, 43, 0.08);
    color: var(--danger);
    font-weight: 700;
  }
  .bd-x:active {
    transform: scale(0.95);
  }
  .bd-add {
    display: flex;
    gap: 0.5rem;
    margin-bottom: 0.4rem;
  }
  .bd-add input {
    flex: 1;
    margin-top: 0;
  }
  .bd-add .bd-add-btn {
    flex: 0 0 auto;
    min-width: 4.5rem;
    min-height: 48px;
  }
  .bd-warn {
    margin: 0.2rem 0;
    font-size: 0.82rem;
    font-weight: 600;
    color: var(--caution);
  }
  .breakdown .actions {
    margin-top: 0.8rem;
  }
  /* ── The card as one surface ─────────────────────────────────────────────
     Headline, lines, story, sections: a vertical rhythm of 0.9rem between
     blocks, 0.35rem inside them, so the eye reads one column top to bottom. */
  .headline {
    margin: 0.15rem 0 0.25rem;
    /* Clear of the ✕ (and the save pill) in the corner. */
    padding-right: max(0px, calc(var(--corner-w, 44px) - 0.6rem));
  }
  /* The chips row sits beside the corner too. */
  .chips {
    padding-right: max(0px, calc(var(--corner-w, 44px) - 0.6rem));
  }
  .line {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    width: 100%;
    margin: 0;
    padding: 0.3rem 0;
    font-size: 0.98rem;
    font-weight: 700;
    color: var(--ink);
    text-align: left;
  }
  .line > :global(svg) {
    flex: 0 0 auto;
    color: var(--ink-soft);
  }
  .line-text {
    flex: 1 1 auto;
    min-width: 0;
  }
  .line.where {
    font-weight: 600;
    color: var(--ink-soft);
  }
  .line.done .line-text,
  .line.when.done {
    text-decoration: line-through;
    opacity: 0.7;
  }
  /* The date line is the handle on the details drawer. */
  .whenbtn {
    margin-left: -0.35rem;
    width: calc(100% + 0.7rem);
    padding: 0.4rem 0.35rem;
    border-radius: 10px;
    transition: background 0.15s ease;
  }
  .whenbtn.placeholder {
    color: var(--teal-ink);
  }
  @media (hover: hover) {
    .whenbtn:hover {
      background: var(--glass);
    }
  }
  .whenbtn:active {
    background: var(--glass);
  }
  .drawer {
    margin: 0.4rem 0 0.6rem;
    padding: 0.2rem 0.9rem 0.9rem;
    border-radius: 16px;
    background: var(--glass);
    animation: kiosk-fade 0.18s ease both;
  }
  .drawer .when-row {
    margin-top: 0.7rem;
  }
  .drawer .duo {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
    column-gap: 0.8rem;
  }
  .story {
    margin: 0.5rem 0 0.2rem;
  }

  /* A titled block: hosts, participants, steps. */
  .sec {
    margin-top: 1rem;
  }
  .sec-h {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 1.8rem;
    margin-bottom: 0.45rem;
  }
  .sec-h .elab {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
  }
  .sec-n {
    font-size: 0.78rem;
    font-weight: 700;
    color: var(--muted);
  }
  /* The AI spark, at the end of the steps header: quiet until wanted. */
  .spark {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    min-height: 36px;
    padding: 0 0.75rem;
    border-radius: 999px;
    font-size: 0.8rem;
    font-weight: 800;
    color: var(--teal-ink);
    background: var(--teal-wash);
  }
  .spark:disabled {
    opacity: 0.6;
  }
  .steps {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.2rem;
  }
  .step {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-height: 48px;
    padding: 0.35rem 0.5rem 0.35rem 0.4rem;
    margin-left: -0.4rem;
    width: calc(100% + 0.8rem);
    border-radius: 12px;
    text-align: left;
    font-weight: 700;
    color: var(--ink);
    transition: background 0.15s ease;
  }
  .step:active,
  .step:focus-visible {
    background: var(--glass);
    outline: none;
  }
  @media (hover: hover) {
    .step:hover {
      background: var(--glass);
    }
  }
  .step > :global(svg:last-child) {
    flex: 0 0 auto;
    color: var(--muted);
  }
  .step-dot {
    flex: 0 0 auto;
    width: 1.35rem;
    height: 1.35rem;
    border-radius: 50%;
    border: 1.5px solid var(--teal-ink);
    display: grid;
    place-items: center;
    font-size: 0.75rem;
    color: var(--on-teal);
  }
  .step.settled .step-dot {
    background: var(--teal);
    border-color: var(--teal);
  }
  .step.settled .step-title {
    text-decoration: line-through;
    color: var(--ink-soft);
    font-weight: 600;
  }
  .step-title {
    flex: 1 1 auto;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  /* The line that becomes a step: a "+" and bare text, no box until typing. */
  .step-add {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-height: 48px;
    padding: 0 0.5rem 0 0.4rem;
    margin-left: -0.4rem;
    width: calc(100% + 0.8rem);
    border-radius: 12px;
    color: var(--teal-ink);
  }
  .step-add input {
    flex: 1 1 auto;
    min-width: 0;
    margin: 0;
    padding: 0.5rem 0;
    border: none;
    border-radius: 0;
    background: transparent;
    font-weight: 600;
  }
  .step-add input:focus {
    border-bottom: 1.5px solid var(--teal);
  }
  .step-go {
    flex: 0 0 auto;
    min-height: 36px;
    padding: 0 0.9rem;
    border-radius: 999px;
    font-size: 0.85rem;
    font-weight: 800;
    color: var(--on-teal);
    background: var(--teal);
  }
  .step-go:disabled {
    opacity: 0.6;
  }
  .sec .breakdown {
    margin-top: 0.6rem;
  }

  /* ── The footer ──────────────────────────────────────────────────────────
     Row one: join, appreciate, done — equal thirds, the last one filled.
     Row two: the small tools, each an icon over a word, the width of the row
     shared out so a thumb can land on any of them. */
  .deck {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.5rem;
  }
  .deck.two {
    grid-template-columns: 1fr 1.4fr;
  }
  .deck .primary,
  .deck .ghost {
    flex: none;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    padding: 0 0.6rem;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .deck .primary {
    grid-column: span 1;
  }
  .deck > :only-child {
    grid-column: 1 / -1;
  }
  .toggle.on {
    background: var(--teal-wash);
    color: var(--teal-ink);
    box-shadow: inset 0 0 0 1.5px
      color-mix(in srgb, var(--teal) 45%, transparent);
  }
  .toggle.appreciate.on {
    background: var(--note-coral);
    color: var(--danger);
    box-shadow: none;
  }
  .completed {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    min-height: 52px;
    border-radius: 14px;
    font-weight: 700;
    color: var(--teal-ink);
    background: var(--teal-wash);
  }
  .tools {
    display: flex;
    gap: 0.25rem;
    margin-top: 0.6rem;
  }
  .tool {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.2rem;
    min-height: 52px;
    padding: 0.3rem 0.2rem;
    border-radius: 12px;
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.01em;
    color: var(--ink-soft);
    text-decoration: none;
    transition:
      background 0.15s ease,
      transform 0.1s ease;
  }
  .tool > :global(svg) {
    font-size: 1.15rem;
  }
  .tool span {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tool:active {
    transform: scale(0.95);
    background: var(--glass);
  }
  @media (hover: hover) {
    .tool:hover {
      background: var(--glass);
    }
  }
  .tool.on {
    color: var(--teal-ink);
    background: var(--teal-wash);
  }
  .tool.danger {
    color: var(--danger);
    background: none;
  }
  .tool:disabled {
    opacity: 0.5;
  }
  @media (max-width: 420px) {
    .deck .primary,
    .deck .ghost {
      font-size: 0.92rem;
      padding: 0 0.4rem;
    }
  }
</style>
