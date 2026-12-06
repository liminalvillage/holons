<script lang="ts">
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  // SPDX-License-Identifier: AGPL-3.0-or-later
  import { page } from '$app/stores';
  import { ID } from '../../../dashboard/store';
  import OrgAdmin from '../../../components/admin/OrgAdmin.svelte';
  import ReportsPanel from '../../../components/moderation/ReportsPanel.svelte';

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
  <!-- Reports about content in this space: any holon, organization or not. -->
  <div class="reports-wrap">
    <ReportsPanel holonId={$page.params.id ?? ''} />
  </div>
{/key}

<style>
  .reports-wrap { max-width: 52rem; margin: 0 auto; padding: 0 1.5rem 5rem; }
</style>
