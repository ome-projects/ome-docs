import { escapeHtml } from '../markdown/html';
import type { PageMeta } from './types';

/**
 * The sitemap of the pages under `siteUrl`, in the sitemaps.org format: the
 * home page, then every page that isn't a draft. The home page keeps the
 * trailing slash it's served with; the other pages have none.
 */
export function sitemap(pages: readonly PageMeta[], siteUrl: string): string {
	const urls = [
		`${siteUrl}/`,
		...pages.filter((page) => page.status !== 'draft').map((page) => `${siteUrl}/${page.route}`)
	];
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
		// XML text escapes the same characters as HTML.
		...urls.map((url) => `\t<url><loc>${escapeHtml(url)}</loc></url>`),
		'</urlset>',
		''
	].join('\n');
}
