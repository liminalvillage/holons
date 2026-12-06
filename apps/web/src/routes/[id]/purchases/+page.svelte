<script lang="ts">
	// SPDX-License-Identifier: AGPL-3.0-or-later
	import Purchases from '../../../components/corporate/Purchases.svelte';
	import { page } from '$app/stores';
	import { ID } from '../../../dashboard/store';
	import { onMount } from 'svelte';

	$: if ($page.params.id && $page.params.id !== $ID) {
		ID.set($page.params.id);
	}

	onMount(() => {
		if ($page.params.id) ID.set($page.params.id);
	});
</script>

<svelte:head>
	<title>Shared purchases</title>
</svelte:head>

<Purchases />
