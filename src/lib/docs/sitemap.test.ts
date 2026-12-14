import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { site } from '../config/site';
import { sitemap } from './sitemap';
import { testPage } from './testing';

const siteUrl = 'https://ome-project.org/docs';

describe('sitemap', () => {
	it('lists the home page and every page that is not a draft', () => {
		const pages = [
			testPage('guides/index.md'),
			testPage('guides/deploy/a.md', { status: 'preview' }),
			testPage('guides/deploy/b.md', { status: 'draft' }),
			testPage('reference/api/ome.v1beta1.md', { generated: true })
		];
		expect(sitemap(pages, siteUrl)).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
	<url><loc>https://ome-project.org/docs/</loc></url>
	<url><loc>https://ome-project.org/docs/guides</loc></url>
	<url><loc>https://ome-project.org/docs/guides/deploy/a</loc></url>
	<url><loc>https://ome-project.org/docs/reference/api/ome.v1beta1</loc></url>
</urlset>
`);
	});

	it('escapes URLs for XML', () => {
		expect(sitemap([testPage('guides/q&a.md')], siteUrl)).toContain(
			'<loc>https://ome-project.org/docs/guides/q&amp;a</loc>'
		);
	});

	it('is named in robots.txt', () => {
		const robots = readFileSync(new URL('../../../static/robots.txt', import.meta.url), 'utf8');
		expect(robots.split('\n')).toContain(`Sitemap: ${site.url}/sitemap.xml`);
	});
});
