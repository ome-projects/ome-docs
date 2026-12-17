<script lang="ts">
	import { base } from '$app/paths';
	import { page } from '$app/stores';
	import NotFound from '$lib/components/NotFound.svelte';
</script>

<div class="error-page">
	{#if $page.status === 404}
		<NotFound />
	{:else}
		<h1>Something went wrong</h1>
		<p>{$page.error?.message}</p>
		<p><a href="{base}/">Go to the home page</a></p>
	{/if}
</div>
