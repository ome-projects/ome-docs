import { applySinceLabels } from './since';
import type { PageMeta } from './types';

const CONTENT = '/src/lib/content/';

/** Lazy `?html` modules by file, as `import.meta.glob` returns them. */
export type HtmlModules = Record<string, () => Promise<string>>;

/**
 * Loads a doc page's body: its HTML with since labels applied, or nothing for a
 * draft. The page's universal load runs this in the browser too, so keep this
 * module's imports to `since`: the page registry must stay out of the client.
 */
export async function loadBody(
	page: Pick<PageMeta, 'path' | 'status'>,
	latestRelease: string | null,
	bodies: HtmlModules
): Promise<string> {
	if (page.status === 'draft') return '';
	const load = bodies[`${CONTENT}${page.path}`];
	if (!load) throw new Error(`no HTML module for ${page.path}`);
	return applySinceLabels(await load(), latestRelease);
}
