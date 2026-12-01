<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // The one sheet that reports a card or blocks a person. Opened from any
  // card or face through `askReport` / `askBlock` ($lib/moderation); mounted
  // once by the layout so it stacks above an open card. What a report or a
  // block means is core's (@holons/core/moderation).
  import Modal from "./Modal.svelte";
  import Icon from "./Icon.svelte";
  import { REPORT_REASONS, type ReportReason } from "@holons/core/moderation";
  import { block, moderationRequest, report } from "$lib/moderation";
  import { closeDetail, showNotice } from "$lib/stores";
  import { currentUser, displayName, loginOpen } from "$lib/auth";
  import { nameFor } from "$lib/names";
  import { t, type MessageKey } from "$lib/i18n";

  $: req = $moderationRequest;
  $: me = $currentUser ? String($currentUser.id) : null;

  let reason: ReportReason | null = null;
  let note = "";
  let alsoBlock = false;
  let busy = false;
  let lastReq: typeof req = null;

  // A fresh request starts a fresh form.
  $: if (req !== lastReq) {
    lastReq = req;
    reason = null;
    note = "";
    alsoBlock = false;
    busy = false;
  }

  $: author = req?.kind === "report" ? (req.author ?? null) : null;
  $: personName =
    req?.kind === "block"
      ? req.name?.trim() || nameFor(req.person) || $t("mod.someone")
      : req?.kind === "report"
        ? req.authorName?.trim() ||
          (author ? nameFor(author) : "") ||
          $t("mod.someone")
        : "";
  $: canBlockAuthor = !!author && author !== me;

  function close(): void {
    moderationRequest.set(null);
  }

  function needLogin(): boolean {
    if (me) return false;
    close();
    showNotice($t("mod.loginFirst"));
    loginOpen.set(true);
    return true;
  }

  // Both act on this screen at once (the card or the person leaves the
  // boards before the write lands), so the sheet closes on the tap and the
  // write finishes behind it; only a failed report says so.
  function sendReport(): void {
    if (!req || req.kind !== "report" || !reason || busy) return;
    if (needLogin()) return;
    const draft = {
      record: req.record,
      holon: req.holon,
      lens: req.lens,
      reason,
      note,
      title: req.title,
      author: req.author,
      authorName: req.authorName,
      reporter: me!,
      reporterName: $currentUser ? displayName($currentUser) : undefined,
    };
    const blockToo = alsoBlock && author ? author : null;
    const name = personName;
    busy = true;
    const sent = report(draft);
    if (blockToo) void block(me!, blockToo, name).catch(() => {});
    close();
    closeDetail();
    sent
      .then(() => showNotice($t("mod.sent")))
      .catch((e) => {
        console.warn("[kiosk] report failed:", (e as Error)?.message);
        showNotice($t("mod.failed"));
      });
  }

  function confirmBlock(): void {
    if (!req || req.kind !== "block" || busy) return;
    if (needLogin()) return;
    const person = req.person;
    const name = personName;
    busy = true;
    void block(me!, person, name).catch((e) =>
      console.warn("[kiosk] block failed:", (e as Error)?.message),
    );
    close();
    closeDetail();
    showNotice($t("mod.blocked", { name }));
  }

  const reasonKey = (r: ReportReason) => `mod.reason.${r}` as MessageKey;
</script>

{#if req}
  <Modal
    on:close={close}
    label={req.kind === "report"
      ? $t("mod.reportTitle")
      : $t("mod.blockTitle", { name: personName })}
  >
    <div class="sheet">
      {#if req.kind === "report"}
        <h4><Icon name="flag" /> {$t("mod.reportTitle")}</h4>
        {#if req.title}<p class="what">“{req.title}”</p>{/if}
        <p class="lead">{$t("mod.reportLead")}</p>
        <fieldset class="reasons">
          <legend class="sr">{$t("mod.reportTitle")}</legend>
          {#each REPORT_REASONS as r (r)}
            <label class="reason" class:on={reason === r}>
              <input
                type="radio"
                name="report-reason"
                value={r}
                bind:group={reason}
              />
              <span>{$t(reasonKey(r))}</span>
            </label>
          {/each}
        </fieldset>
        <label class="note">
          <span>{$t("mod.note")}</span>
          <textarea rows="3" maxlength="1000" bind:value={note}></textarea>
        </label>
        {#if canBlockAuthor}
          <label class="also">
            <input type="checkbox" bind:checked={alsoBlock} />
            <span>{$t("mod.alsoBlock", { name: personName })}</span>
          </label>
        {/if}
        <div class="actions">
          <button type="button" on:click={close}>{$t("common.cancel")}</button>
          <button
            type="button"
            class="danger"
            disabled={!reason || busy}
            on:click={sendReport}>{$t("mod.send")}</button
          >
        </div>
      {:else}
        <h4>
          <Icon name="block" />
          {$t("mod.blockTitle", { name: personName })}
        </h4>
        <p class="lead">{$t("mod.blockLead")}</p>
        <div class="actions">
          <button type="button" on:click={close}>{$t("common.cancel")}</button>
          <button
            type="button"
            class="danger"
            disabled={busy}
            on:click={confirmBlock}>{$t("mod.block")}</button
          >
        </div>
      {/if}
    </div>
  </Modal>
{/if}

<style>
  .sheet {
    text-align: left;
    color: var(--ink);
  }
  h4 {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    margin: 0 0 0.6rem;
    font-size: 1.15rem;
    color: var(--ink);
  }
  .what {
    margin: 0 0 0.4rem;
    font-weight: 700;
    overflow-wrap: anywhere;
  }
  .lead {
    margin: 0 0 0.9rem;
    font-size: 0.92rem;
    line-height: 1.45;
    color: var(--ink-soft);
  }
  .reasons {
    border: 0;
    padding: 0;
    margin: 0 0 0.8rem;
    display: grid;
    gap: 0.4rem;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
  .reason,
  .also {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-height: 44px;
    padding: 0 0.8rem;
    border-radius: 12px;
    border: 1.5px solid var(--line);
    background: var(--card);
    cursor: pointer;
  }
  .reason.on {
    border-color: var(--teal);
  }
  .reason input,
  .also input {
    width: 1.2rem;
    height: 1.2rem;
    accent-color: var(--teal);
    flex: none;
  }
  .also {
    border: 0;
    padding: 0;
    margin: 0 0 0.6rem;
    background: none;
  }
  .note {
    display: grid;
    gap: 0.3rem;
    margin: 0 0 0.8rem;
    font-size: 0.9rem;
    color: var(--ink-soft);
  }
  .note textarea {
    width: 100%;
    box-sizing: border-box;
    border-radius: 12px;
    border: 1.5px solid var(--line);
    background: var(--card);
    color: var(--ink);
    padding: 0.6rem;
    font: inherit;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
    margin-top: 0.6rem;
  }
  .actions button {
    flex: 1;
    min-width: 8rem;
    min-height: 52px;
    border-radius: 14px;
    background: var(--card);
    border: 1.5px solid var(--line);
    color: var(--teal-ink);
    font-size: 0.95rem;
    font-weight: 700;
  }
  .actions button.danger {
    background: var(--danger);
    border-color: var(--danger);
    color: var(--on-danger);
  }
  .actions button:disabled {
    opacity: 0.5;
  }
</style>
