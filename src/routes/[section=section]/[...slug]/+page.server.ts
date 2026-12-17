import { error } from '@sveltejs/kit';
import { nav } from '$lib/config/nav';
import { docPageData } from '$lib/docs/page-data';
import { registry } from '$lib/docs/pages';
import { routeParams } from '$lib/docs/paths';
import { redirects } from '$lib/docs/redirects';
import type { EntryGenerator, PageServerLoad } from './$types';

// Builds every page in the registry, including any that no other page links to.
export const entries: EntryGenerator = () => registry.pages.map((page) => routeParams(page.route));

export const load: PageServerLoad = async ({ params, parent }) => {
	const route = params.slug ? `${params.section}/${params.slug}` : params.section;
	const page = registry.getPage(route);
	if (!page) error(404, 'Page not found');

	const { github } = await parent();
	return docPageData(page, { registry, nav, redirects, latestRelease: github.version });
};
