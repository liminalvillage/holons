<script lang="ts">
  // The legacy landing path (sign-in still routes here): the space's Home.
  import Home from '../../../components/home/Home.svelte';
  import { page } from '$app/stores';
  import { ID } from '../../../dashboard/store';

  $: if ($page.params.id && $page.params.id !== $ID) {
    ID.set($page.params.id);
  }
</script>

<svelte:head>
  <title>Home</title>
</svelte:head>

{#key $page.params.id}
  <Home holonId={$page.params.id ?? ''} />
{/key}
