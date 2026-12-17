import { loadBody } from '$lib/docs/page-body';
import type { PageLoad } from './$types';

// The body loads here, not in +page.server.ts: a universal load's result isn't
// serialized into the page or its __data.json. The browser imports the page's
// HTML module, a chunk of its own, when it hydrates or navigates.
const bodies = import.meta.glob<string>('/src/lib/content/**/*.md', {
	query: '?html',
	import: 'default'
});

export const load: PageLoad = async ({ data }) => ({
	...data,
	html: await loadBody(data.page, data.latestRelease, bodies)
});
