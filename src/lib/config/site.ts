/**
 * Site identity and repository locations. `repo` is the product: the GitHub
 * badge, the latest release and the issue links read it. `docsRepo` is this
 * repository: the Edit and source links read it, with `branch` and
 * `contentDir`.
 */
export const site = {
	name: 'OME',
	longName: 'Open Model Engine',
	description:
		'OME is a Kubernetes operator for serving large language models. Declare a model, and OME picks the runtime, places it on the right GPUs, and lets you roll out changes as canaries.',
	url: 'https://ome-project.org/docs',
	repo: 'ome-projects/ome',
	docsRepo: 'ome-projects/ome-docs',
	branch: 'main',
	contentDir: 'src/lib/content',
	// Where the Hugo site served its pages. scripts/legacy-site.ts writes the
	// pages that forward from there to this site.
	legacyDocsUrl: 'https://ome-projects.github.io/ome/docs'
} as const;

export const repoUrl = `https://github.com/${site.repo}`;
export const docsRepoUrl = `https://github.com/${site.docsRepo}`;

const siteOrigin = new URL(site.url).origin;

/**
 * The canonical URL of a path as the site serves it, such as `/docs/` for the
 * home page or `/docs/guides`: the same path on the production origin, so a
 * page reached through another host names the production address.
 */
export function canonicalUrl(pathname: string): string {
	return `${siteOrigin}${pathname}`;
}

/** GitHub editor URL for a content path such as `guides/index.md`. */
export function editUrl(path: string): string {
	return `${docsRepoUrl}/edit/${site.branch}/${site.contentDir}/${path}`;
}

/** Raw Markdown URL for a content path. */
export function sourceUrl(path: string): string {
	return `https://raw.githubusercontent.com/${site.docsRepo}/${site.branch}/${site.contentDir}/${path}`;
}
