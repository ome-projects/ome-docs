<script lang="ts">
	import '../app.css';
	import '../styles/docs.css';
	import '../styles/home.css';
	import '../styles/search.css';
	import { onNavigate } from '$app/navigation';
	import { page } from '$app/stores';
	import SiteFooter from '$lib/components/SiteFooter.svelte';
	import SiteHeader from '$lib/components/SiteHeader.svelte';
	import { canonicalUrl, site } from '$lib/config/site';
	import { heroShaderActive, heroShaderEnergy } from '$lib/stores/hero-shader';
	import type { LayoutData } from './$types';

	onNavigate((navigation) => {
		if (typeof document === 'undefined') return;
		if (!document.startViewTransition) return;
		if (navigation.willUnload) return;
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

		// The home hero is full-viewport with a negative margin; morphing main's bounds looks like the hero sliding up.
		if (navigation.from?.route.id === '/' || navigation.to?.route.id === '/') return;

		return new Promise<void>((resolve) => {
			document.startViewTransition(async () => {
				resolve();
				await navigation.complete;
			});
		});
	});

	$effect(() => {
		if ($page.route.id !== '/') {
			heroShaderActive.set(false);
			heroShaderEnergy.set(0);
		}
	});

	// Pages set `title` and `description` in their load data.
	const title = $derived<string | undefined>($page.data.title);
	const pageTitle = $derived.by(() => {
		if ($page.error) {
			return `${$page.status === 404 ? 'Page not found' : 'Something went wrong'} · ${site.name}`;
		}
		return title ? `${title} · ${site.name}` : `${site.name} · ${site.longName}`;
	});
	const description = $derived<string>($page.data.description ?? site.description);
	const canonical = $derived(canonicalUrl($page.url.pathname));

	let { data, children }: { data: LayoutData; children: import('svelte').Snippet } = $props();

	const isHome = $derived($page.route.id === '/');

	// On docs pages the skip link also passes the sidebar, to DocsLayout's content column.
	// Elsewhere, including a docs URL's error page, it goes to main.
	const skipTarget = $derived(
		$page.route.id === '/[section=section]/[...slug]' && !$page.error ? 'content' : 'main'
	);
</script>

<svelte:head>
	<title>{pageTitle}</title>
	<meta name="description" content={description} />
	{#if !$page.error}
		<link rel="canonical" href={canonical} />
		<meta property="og:site_name" content={site.name} />
		<meta property="og:type" content={isHome ? 'website' : 'article'} />
		<meta property="og:title" content={title ?? pageTitle} />
		<meta property="og:description" content={description} />
		<meta property="og:url" content={canonical} />
		<meta name="twitter:card" content="summary" />
	{/if}
</svelte:head>

<div
	class="site-shell"
	class:site-shell--home={isHome}
	style:--hero-shader-energy={isHome ? $heroShaderEnergy : 0}
>
	<a class="skip-link" href="#{skipTarget}">Skip to main content</a>
	<SiteHeader github={data.github} />
	<main id="main" class="site-main" class:site-main--docs={!isHome} tabindex="-1">
		{@render children()}
	</main>
	<SiteFooter />
</div>
