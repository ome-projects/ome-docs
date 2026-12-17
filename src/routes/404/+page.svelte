<script lang="ts">
	import NotFound from '$lib/components/NotFound.svelte';
</script>

<!-- Prerendered to 404.html, which Cloudflare serves, with status 404, at any
address under the base that has no file. -->
<svelte:head>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="error-page">
	<NotFound />
</div>
