<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  import Icon from "$lib/components/Icon.svelte";
  import InlineText from "$lib/components/InlineText.svelte";
  import PeoplePicker from "$lib/components/PeoplePicker.svelte";
  import type { IconName } from "$lib/icons";
  //
  // The proposals: one row per change, each to accept (✓), drop (✕) or
  // correct by tapping the value that is wrong. Nothing is written until it
  // is accepted; a follow-up request refines the rows in place. Under them,
  // what could not be proposed: a choice to tap, or one line saying why.
  import {
    hasDrifted,
    type FieldDiff,
    type LoanOp,
    type StagedChange,
  } from "@holons/core/actions";
  import {
    buildScheduleFields,
    hostsOf,
    scheduleToFields,
    shiftSchedule,
    type QuestParticipant,
  } from "@holons/core/tasks";
  import { localFieldsToStored } from "@holons/core/datetime";
  import { loginOpen } from "$lib/auth";
  import { holonId, partnerNames, rawQuests } from "$lib/stores";
  import { locale, t } from "$lib/i18n";
  import {
    accept,
    amend,
    asks,
    choose,
    discard,
    dismissNote,
    panelOpen,
    plan,
    setPeople,
    touch,
    type VoiceNote,
  } from "$lib/voice/plan";

  $: changes = $plan.changeset.changes;
  $: busy = $plan.applying.size > 0;

  const FIELD_KEY = {
    title: "voice.plan.field.title",
    description: "voice.plan.field.description",
    category: "voice.plan.field.category",
    picture: "voice.plan.field.picture",
    schedule: "voice.plan.field.schedule",
    loan: "voice.plan.field.schedule",
    participants: "voice.plan.field.participants",
    hosts: "voice.plan.field.hosts",
    status: "voice.plan.field.status",
  } as const;
  const fieldLabel = (field: string): string =>
    field in FIELD_KEY ? $t(FIELD_KEY[field as keyof typeof FIELD_KEY]) : field;

  const KIND_ICON: Record<StagedChange["kind"], IconName> = {
    create: "plus",
    update: "pencil",
    participants: "users",
    hosts: "crown",
    complete: "check-square",
    privacy: "lock",
    loan: "shelf",
  };

  /** What a row does, in words: for people, who comes and who goes. */
  $: kindLabel = (c: StagedChange): string => {
    const { kind } = c;
    if (kind === "participants" || kind === "hosts") {
      const [before, after] = (["before", "after"] as const).map((k) =>
        c.diff.flatMap((d) => (Array.isArray(d[k]) ? (d[k] as string[]) : [])),
      );
      const says = (key: "add" | "remove", who: string[]) =>
        who.length
          ? [$t(`voice.plan.kind.${key}.${kind}`, { who: who.join(", ") })]
          : [];
      return [
        ...says(
          "add",
          after.filter((n) => !before.includes(n)),
        ),
        ...says(
          "remove",
          before.filter((n) => !after.includes(n)),
        ),
      ].join(" · ");
    }
    if (c.op.type === "loan") return $t(`voice.plan.kind.${c.op.verb}`);
    if (c.op.type === "privacy") {
      const w = c.op.withHolon;
      return $t(`voice.plan.kind.${c.op.verb}`, {
        holon: w ? (w.name ?? w.id) : "",
      });
    }
    return $t(`voice.plan.kind.${c.kind as "create" | "update" | "complete"}`);
  };

  /**
   * The rows of a change worth reading: the heading already says the rest. A
   * new card always has its day and its people, so they can be added by hand.
   */
  function lines(c: StagedChange): FieldDiff[] {
    if (c.kind === "complete" || c.kind === "privacy") return [];
    if (c.op.type === "loan" && c.op.verb === "return") return [];
    if (c.kind !== "create") return c.diff;
    const has = (f: string) => c.diff.find((d) => d.field === f);
    return [
      has("schedule") ?? { field: "schedule", before: null, after: "" },
      has("participants") ?? { field: "participants", before: [], after: [] },
      ...["hosts", "description", "category", "picture"].flatMap(
        (f) => has(f) ?? [],
      ),
    ];
  }

  /** The live record moved, where this change touches it, since previewed. */
  $: editedSince = (c: StagedChange): boolean =>
    hasDrifted(
      c,
      $rawQuests.find((q) => String(q.id ?? "") === c.localId),
    );

  /** "Fri 25 Dec, 14:00–15:00", in the reader's language and clock. */
  $: spell = (w: When): string => {
    if (!w.startDate) return $t("voice.plan.unscheduled");
    const date = (day: string, clock: string) =>
      new Date(`${day}T${clock || "00:00"}`);
    const fmt = new Intl.DateTimeFormat($locale, {
      weekday: "short",
      day: "numeric",
      month: "short",
      ...(w.startTime ? { hour: "numeric", minute: "2-digit" } : {}),
    });
    const start = date(w.startDate, w.startTime);
    if (!w.endDate) return fmt.format(start);
    return fmt.formatRange(start, date(w.endDate, w.endTime));
  };

  $: shown = (
    c: StagedChange,
    d: FieldDiff,
    side: "before" | "after",
  ): string => {
    if (d.field === "loan") return spell(whenOf(c));
    if (d.field === "schedule") return spell(scheduleToFields(c[side]));
    const v = d[side];
    if (Array.isArray(v))
      return v.length ? v.join(", ") : $t("voice.plan.nobody");
    return v == null || v === "" ? "—" : String(v);
  };

  // ── Correcting a value ────────────────────────────────────────────────
  /** The value being corrected: `<change id>:<field>`. */
  let editing = "";
  const canEdit = (d: FieldDiff) => d.field !== "picture";
  const isText = (d: FieldDiff) =>
    d.field === "title" || d.field === "description" || d.field === "category";

  function loanFields(op: LoanOp) {
    const [startDate, startTime = ""] = (op.start ?? "").split("T");
    const [endDate, endTime = ""] = (op.end ?? "").split("T");
    return { startDate, startTime, endDate, endTime };
  }

  function whenOf(c: StagedChange) {
    return c.op.type === "loan"
      ? loanFields(c.op as LoanOp)
      : scheduleToFields(c.after);
  }

  type When = ReturnType<typeof whenOf>;
  function setWhen(c: StagedChange, part: keyof When, value: string) {
    const was = whenOf(c);
    let f = { ...was, [part]: value };
    const start = localFieldsToStored(f.startDate, f.startTime);
    // Moving the start keeps the length, as dragging a card does.
    if (start && (part === "startDate" || part === "startTime"))
      f = scheduleToFields(shiftSchedule(buildScheduleFields(was), start));
    if (c.op.type === "loan") {
      if (!f.startDate) return;
      f.endDate ||= f.startDate;
      const at = (d: string, clock: string) => (clock ? `${d}T${clock}` : d);
      const timed = !!f.startTime && !!f.endTime;
      amend(c.id, {
        start: at(f.startDate, timed ? f.startTime : ""),
        end: at(f.endDate, timed ? f.endTime : ""),
      });
    } else amend(c.id, buildScheduleFields(f));
  }

  const setText = (c: StagedChange, field: string, value: string) => {
    const v = value.trim();
    if (field === "title" && !v) return;
    if (v !== String(c.after[field] ?? "")) amend(c.id, { [field]: v });
  };

  const peopleOf = (c: StagedChange, field: string): QuestParticipant[] =>
    field === "hosts" ? hostsOf(c.after) : (c.after.participants ?? []);

  function pickPeople(
    c: StagedChange,
    field: string,
    next: QuestParticipant[],
  ) {
    void setPeople(
      c,
      field === "hosts" ? "host" : "participant",
      peopleOf(c, field),
      next,
    );
  }

  // ── What could not be proposed ────────────────────────────────────────
  $: say = (n: VoiceNote): string => {
    const p = { title: n.title ?? "", who: n.who ?? "", ref: n.ref ?? "" };
    if (n.kind === "choose")
      return $t(`voice.note.choose.${n.field ?? "task"}`);
    if (n.kind === "missing")
      return n.ref
        ? $t(`voice.note.missing.${n.field ?? "task"}`, p)
        : $t("voice.note.unclear");
    if (n.kind === "failed") return n.message || $t("voice.serviceUnreachable");
    return $t(`voice.note.${n.kind}`, p);
  };

  $: refused = (code: string): string =>
    code === "overlaps"
      ? $t("voice.plan.overlaps")
      : code === "failed"
        ? $t("voice.plan.failed")
        : `${$t("voice.plan.failed")} (${code})`;

  function onKey(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    if (editing) editing = "";
    else panelOpen.set(false);
  }
</script>

<svelte:window on:keydown={onKey} />

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section
  class="panel"
  aria-label={$t("voice.plan.title", { n: changes.length })}
  aria-live="polite"
  on:pointerdown={touch}
  on:keydown={touch}
>
  <header>
    <p class="heard">
      {#if $plan.heard}“{$plan.heard}”{/if}
    </p>
    <button
      class="close"
      aria-label={$t("common.close")}
      title={$t("common.close")}
      on:click={() =>
        changes.length || $plan.notes.some(asks)
          ? panelOpen.set(false)
          : discard()}><Icon name="chevron-down" /></button
    >
  </header>

  <ul class="rows">
    {#each changes as c (c.id)}
      {@const working = $plan.applying.has(c.id)}
      {@const error = $plan.errors[c.id]}
      <li class="row" class:working>
        <div class="body">
          <span class="kind"
            ><Icon name={KIND_ICON[c.kind]} />
            {kindLabel(c)}{#if c.holon !== $holonId}
              · {$t("voice.plan.inHolon", {
                holon: $partnerNames[c.holon] ?? c.holon,
              })}{/if}</span
          >
          {#if c.kind === "create"}
            <InlineText
              value={c.title}
              variant="title"
              ariaLabel={$t("voice.plan.field.title")}
              on:commit={(e) => setText(c, "title", e.detail)}
            />
          {:else}
            <strong class="title">{String(c.before?.title ?? c.title)}</strong>
          {/if}

          {#each lines(c) as d (d.field)}
            {@const at = `${c.id}:${d.field}`}
            <div class="line">
              <span class="field">{fieldLabel(d.field)}</span>
              {#if editing === at && isText(d)}
                <InlineText
                  value={String(d.after ?? "")}
                  singleLine={d.field !== "description"}
                  autofocus
                  ariaLabel={fieldLabel(d.field)}
                  on:commit={(e) => {
                    editing = "";
                    setText(c, d.field, e.detail);
                  }}
                />
              {:else if editing === at && (d.field === "schedule" || d.field === "loan")}
                {@const w = whenOf(c)}
                <span class="when">
                  <input
                    type="date"
                    value={w.startDate}
                    aria-label={$t("voice.plan.startDate")}
                    on:change={(e) =>
                      setWhen(c, "startDate", e.currentTarget.value)}
                  />
                  <input
                    type="time"
                    value={w.startTime}
                    aria-label={$t("voice.plan.startTime")}
                    on:change={(e) =>
                      setWhen(c, "startTime", e.currentTarget.value)}
                  />
                  <span aria-hidden="true">–</span>
                  <input
                    type="date"
                    value={w.endDate}
                    aria-label={$t("voice.plan.endDate")}
                    on:change={(e) =>
                      setWhen(c, "endDate", e.currentTarget.value)}
                  />
                  <input
                    type="time"
                    value={w.endTime}
                    aria-label={$t("voice.plan.endTime")}
                    on:change={(e) =>
                      setWhen(c, "endTime", e.currentTarget.value)}
                  />
                  <button
                    class="ok"
                    aria-label={$t("common.done")}
                    on:click={() => (editing = "")}
                    ><Icon name="check" /></button
                  >
                </span>
              {:else if d.field === "participants" || d.field === "hosts"}
                <PeoplePicker
                  people={peopleOf(c, d.field)}
                  on:change={(e) => pickPeople(c, d.field, e.detail)}
                  addLabel={$t("voice.plan.addPerson")}
                  removeLabel={(name) =>
                    $t("voice.plan.removePerson", { name })}
                />
              {:else}
                <span class="value">
                  {#if c.kind === "update"}<s>{shown(c, d, "before")}</s>
                    <Icon name="arrow-right" />{/if}
                  {#if canEdit(d)}
                    <button
                      class="edit"
                      title={$t("voice.plan.edit")}
                      on:click={() => (editing = at)}
                      >{shown(c, d, "after")}</button
                    >
                  {:else}<b>{shown(c, d, "after")}</b>{/if}
                </span>
              {/if}
            </div>
          {/each}

          {#each c.warnings as w}
            <p class="warn"><Icon name="warning" /> {w}</p>
          {/each}
          {#if editedSince(c)}
            <p class="warn">
              <Icon name="warning" />
              {$t("voice.plan.changedSince")}
            </p>
          {/if}
          {#if error}
            <p class="warn bad" role="alert">
              <Icon name="warning" />
              {refused(error)}
            </p>
          {/if}
        </div>
        <div class="decide">
          <button
            class="round no"
            disabled={working}
            aria-label={$t("voice.plan.discardOne", { title: c.title })}
            title={$t("voice.plan.discard")}
            on:click={() => discard(c.id)}><Icon name="close" /></button
          >
          <button
            class="round yes"
            disabled={working}
            aria-label={$t("voice.plan.acceptOne", { title: c.title })}
            title={$t("voice.plan.accept")}
            on:click={() => void accept(c.id)}><Icon name="check" /></button
          >
        </div>
      </li>
    {/each}

    {#each $plan.notes as n (n.id)}
      <li class="row note">
        <div class="body">
          <p>{say(n)}</p>
          {#if n.candidates?.length}
            <div class="chips">
              {#each n.candidates as cand (cand.id)}
                <button class="chip" on:click={() => void choose(n, cand.id)}
                  >{cand.title}</button
                >
              {/each}
            </div>
          {:else if n.kind === "login"}
            <div class="chips">
              <button
                class="chip"
                on:click={() => {
                  dismissNote(n.id);
                  loginOpen.set(true);
                }}>{$t("voice.note.signIn")}</button
              >
            </div>
          {/if}
        </div>
        <button
          class="round no"
          aria-label={$t("common.close")}
          on:click={() => dismissNote(n.id)}><Icon name="close" /></button
        >
      </li>
    {/each}
  </ul>

  {#if changes.length > 1}
    <footer>
      <button class="all no" disabled={busy} on:click={() => discard()}>
        {$t("voice.plan.discardAll")}
      </button>
      <button class="all yes" disabled={busy} on:click={() => void accept()}>
        {busy
          ? $t("voice.plan.applying")
          : $t("voice.plan.acceptAll", { n: changes.length })}
      </button>
    </footer>
  {/if}
</section>

<style>
  .panel {
    flex: 0 1 auto;
    min-height: 0;
    width: 100%;
    max-height: min(70dvh, 36rem);
    display: flex;
    flex-direction: column;
    background: var(--card);
    color: var(--ink);
    border: 1px solid var(--line);
    border-radius: 18px;
    box-shadow: var(--shadow-soft);
    overflow: hidden;
  }
  header {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.35rem 0.5rem 0.35rem 1rem;
  }
  .heard {
    flex: 1 1 auto;
    margin: 0;
    color: var(--ink-soft);
    font-style: italic;
    font-size: 0.95rem;
    overflow-wrap: anywhere;
  }
  .close {
    flex: 0 0 auto;
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--ink-soft);
    font-size: 1.15rem;
    cursor: pointer;
  }
  .rows {
    list-style: none;
    margin: 0;
    padding: 0 0.8rem 0.3rem 1rem;
    overflow-y: auto;
    flex: 1 1 auto;
    min-height: 0;
  }
  .row {
    display: flex;
    align-items: flex-start;
    gap: 0.6rem;
    padding: 0.7rem 0;
    border-top: 1px solid var(--line);
  }
  .row.working {
    opacity: 0.55;
  }
  .body {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }
  .kind {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.35rem;
    font-size: 0.85rem;
    font-weight: 700;
    color: var(--teal-ink);
  }
  .title {
    font-size: 1.1rem;
    overflow-wrap: anywhere;
  }
  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.1rem 0.6rem;
    font-size: 0.95rem;
  }
  .field {
    flex: 0 0 4.2rem;
    color: var(--ink-soft);
    font-size: 0.85rem;
  }
  .value {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .value s {
    color: var(--ink-soft);
  }
  /* A value that can be corrected: a dashed underline says "tap me". */
  .edit {
    min-height: 36px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--ink);
    font: inherit;
    font-weight: 700;
    text-align: left;
    text-decoration: underline dashed var(--teal-ink) 1.5px;
    text-underline-offset: 0.3em;
    cursor: pointer;
    overflow-wrap: anywhere;
  }
  .when {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.35rem;
  }
  .when input {
    min-height: 40px;
    padding: 0 0.5rem;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--paper);
    color: var(--ink);
    font: inherit;
    font-size: 1rem;
  }
  .ok {
    width: 40px;
    height: 40px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 50%;
    background: var(--paper-deep);
    color: var(--ink);
    cursor: pointer;
  }
  .warn {
    margin: 0;
    font-size: 0.85rem;
    color: var(--ink-soft);
  }
  .warn.bad {
    color: var(--danger);
    font-weight: 700;
  }
  .decide {
    display: flex;
    gap: 0.5rem;
  }
  .round {
    flex: 0 0 auto;
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 50%;
    font-size: 1.15rem;
    cursor: pointer;
  }
  .no {
    background: var(--paper-deep);
    color: var(--ink);
  }
  .yes {
    background: var(--teal);
    color: var(--on-teal);
  }
  .note p {
    margin: 0;
    padding: 0.6rem 0 0;
  }
  .note .round {
    background: transparent;
    color: var(--ink-soft);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    padding-top: 0.4rem;
  }
  .chip {
    min-height: 44px;
    padding: 0 1rem;
    border-radius: 999px;
    border: 1.5px solid var(--teal-ink);
    background: transparent;
    color: var(--teal-ink);
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  footer {
    flex: 0 0 auto;
    display: flex;
    gap: 0.6rem;
    padding: 0.7rem 0.8rem;
    border-top: 1px solid var(--line);
  }
  .all {
    flex: 1 1 0;
    min-height: 48px;
    padding: 0 1rem;
    border: 0;
    border-radius: 14px;
    font-weight: 700;
    font-size: 1rem;
    cursor: pointer;
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
