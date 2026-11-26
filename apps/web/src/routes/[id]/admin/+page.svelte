<script lang="ts">
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  // SPDX-License-Identifier: AGPL-3.0-or-later
  import { page } from '$app/stores';
  import { ID } from '../../../dashboard/store';
  import OrgAdmin from '../../../components/admin/OrgAdmin.svelte';

  $effect(() => {
    const id = $page.params.id;
    if (id && id !== $ID) ID.set(id);
  });
</script>

<svelte:head>
  <title>Admin</title>
</svelte:head>

{#key $page.params.id}
  <OrgAdmin holonId={$page.params.id ?? ''} />
{/key}
