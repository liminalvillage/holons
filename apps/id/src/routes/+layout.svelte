<!--
SPDX-License-Identifier: AGPL-3.0-or-later
SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
-->
<script lang="ts">
  import "../app.css";
  import KeySeal from "$lib/KeySeal.svelte";

  let { data, children } = $props();
</script>

<svelte:head>
  <title>{data.service}</title>
</svelte:head>

<div class="page">
  <a class="brand" href="/account"><KeySeal size={26} />{data.service}</a>
  <main>
    {@render children()}
  </main>
</div>
