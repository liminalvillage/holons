<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // One tap from the bar: the Pots this device has opened, as a sheet. A row
  // opens that Pot's map and the sheet is gone.
  import { createEventDispatcher } from "svelte";
  import BottomSheet from "./BottomSheet.svelte";
  import PotList from "./PotList.svelte";
  import { t } from "$lib/i18n";

  const dispatch = createEventDispatcher<{ close: void }>();
</script>

<BottomSheet title={$t("pots.title")} on:close={() => dispatch("close")}>
  <PotList on:opened={() => dispatch("close")} />
</BottomSheet>
