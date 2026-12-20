<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // A pot's name and what it is for, for its admins to set right: a typo, a
  // better name, a line about its purpose. Core checks who may (`renameHolon`)
  // and the registry follows, so the new name is the one others find.
  import {
    HOLON_DESCRIPTION_MAX,
    HOLON_NAME_MAX,
    type FlowGraphNode,
  } from "@holons/core/flows";
  import { createEventDispatcher } from "svelte";
  import BottomSheet from "./BottomSheet.svelte";
  import { failure } from "$lib/format";
  import { nameFor } from "$lib/graph";
  import { t } from "$lib/i18n";
  import { showNotice } from "$lib/notice";
  import { rename } from "$lib/start";

  export let node: FlowGraphNode;

  const dispatch = createEventDispatcher<{ close: void }>();

  let name = nameFor(node.id, node.label);
  let about = node.description ?? "";
  let busy = false;
  let error = "";

  async function save() {
    if (!name.trim() || busy) return;
    busy = true;
    error = "";
    try {
      await rename(node.id, { name, description: about });
      showNotice($t("rename.done"));
      dispatch("close");
    } catch (err) {
      error = failure($t("rename.failed"), err);
    } finally {
      busy = false;
    }
  }
</script>

<BottomSheet title={$t("rename.title")} on:close={() => dispatch("close")}>
  <form on:submit|preventDefault={save}>
    <label class="field">
      <span>{$t("start.name")}</span>
      <input
        bind:value={name}
        maxlength={HOLON_NAME_MAX}
        autocomplete="off"
        required
      />
    </label>
    <label class="field">
      <span>{$t("rename.about")}</span>
      <textarea bind:value={about} rows="3" maxlength={HOLON_DESCRIPTION_MAX}
      ></textarea>
    </label>
    {#if error}<p class="notice warn" role="alert">{error}</p>{/if}
    <button class="btn wide" type="submit" disabled={busy || !name.trim()}
      >{busy ? $t("split.saving") : $t("common.save")}</button
    >
  </form>
</BottomSheet>

<style>
  .field {
    display: grid;
    gap: 4px;
    margin: 4px 0 12px;
  }
  .field span {
    font-size: 0.82rem;
    font-weight: 700;
    color: var(--ink-soft);
  }
  input,
  textarea {
    width: 100%;
    padding: 12px 14px;
    border-radius: 12px;
    border: 1.5px solid var(--line);
    background: var(--paper);
    color: var(--ink);
    font: inherit;
    font-size: 16px;
  }
  input {
    min-height: var(--tap);
  }
  .wide {
    width: 100%;
  }
</style>
