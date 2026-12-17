<script lang="ts">
	import { browser } from '$app/environment';
	import { base } from '$app/paths';
	import { page } from '$app/stores';
	import { headerNavItems } from '$lib/config/header';
	import { searchGuess } from '$lib/ui/not-found';

	// The 404 route is prerendered once and served at every missing address, so
	// the guess waits for the browser, which knows the address.
	const guess = $derived(browser ? searchGuess($page.url.pathname) : '');
</script>

<h1>Page not found</h1>
<p>There's no page at this address. It may have moved when the docs were reorganized.</p>
<form class="search-page-form" method="GET" action="{base}/search" role="search">
	<input
		value={guess}
		type="search"
		name="q"
		autocomplete="off"
		spellcheck="false"
		placeholder="Search the docs"
		aria-label="Search the docs"
	/>
</form>
<ul class="error-page-links">
	{#each headerNavItems as item (item.href)}
		<li><a href={item.href}>{item.label}</a></li>
	{/each}
</ul>
