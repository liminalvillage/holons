<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors -->
<script lang="ts">
	// /auth/app — where an emailed sign-in link the app asked for lands
	// (#magic=…; a universal / App Link, routes/.well-known). Splash, which the
	// layout shows over every page until someone is signed in, redeems it.
	// Once signed in there is nothing to see here: go home.
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	onMount(() => void goto('/', { replaceState: true }));
</script>
