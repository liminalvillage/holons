<!--
SPDX-License-Identifier: AGPL-3.0-or-later
SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
-->
<script lang="ts">
  import { page } from "$app/state";
</script>

<h1>{page.status === 404 ? "Nothing here" : "That did not work"}</h1>
<p class="lead">{page.error?.message}</p>
