import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import DocsLayout from '$lib/components/DocsLayout.svelte';
import { buildNavTree } from '$lib/docs/navigation';
import { registry } from '$lib/docs/pages';
import { testPage } from '$lib/docs/testing';
import Layout from './+layout.svelte';

// The page store the layout and the header read, set per test.
const page = vi.hoisted(() => ({
	route: { id: '/' as string | null },
	url: new URL('http://localhost/docs/'),
	status: 200,
	error: null as { message: string } | null
}));

vi.mock('$app/navigation', () => ({ onNavigate: () => {} }));
vi.mock('$app/stores', () => ({
	page: {
		subscribe(run: (value: unknown) => void) {
			run({ ...page, params: {}, data: {} });
			return () => {};
		}
	}
}));

const github = {
	fullName: 'ome-projects/ome',
	url: 'https://github.com/ome-projects/ome',
	version: null,
	stars: null,
	forks: null
};

const snippet = (html: string) => createRawSnippet(() => ({ render: () => html }));

/** The root layout around a page's HTML. */
function renderLayout(routeId: string, path: string, pageHtml: string, status = 200): string {
	page.route = { id: routeId };
	page.url = new URL(path, 'http://localhost');
	page.status = status;
	page.error = status === 200 ? null : { message: 'Page not found' };
	return render(Layout, { props: { data: { github }, children: snippet(pageHtml) } }).body;
}

/** A docs page: DocsLayout, with its sidebar, around an article. */
function docsPage(): string {
	const section = {
		id: 'guides' as const,
		label: 'Guides',
		groups: [{ label: null, pages: ['a.md'] }]
	};
	const tree = buildNavTree(section, (path) => testPage(path));
	const children = snippet('<article><a href="#overview">Overview</a></article>');
	return render(DocsLayout, { props: { tree, route: 'guides/a', toc: [], children } }).body;
}

/** The first element the Tab key reaches. */
const firstTabStop = (html: string) =>
	html.match(/<(?:a|button|input|select|textarea)\b[^>]*>/)?.[0];

/** The opening tags of the elements with an id. */
const withId = (html: string, id: string) =>
	html.match(new RegExp(`<\\w+\\b[^>]* id="${id}"[^>]*>`, 'g'));

describe('skip link', () => {
	it('goes to main on the home page', () => {
		const body = renderLayout('/', '/docs/', '<a href="/docs/guides">Guides</a>');
		expect(firstTabStop(body)).toMatch(/^<a\b[^>]* href="#main"/);
		// tabindex lets the link move focus to main, so the next Tab starts there.
		expect(withId(body, 'main')).toEqual([expect.stringMatching(/^<main\b.* tabindex="-1"/)]);
		expect(withId(body, 'content')).toBeNull();
	});

	it('goes past the sidebar to the content column on a docs page', () => {
		const body = renderLayout('/[section=section]/[...slug]', '/docs/guides/a', docsPage());
		expect(firstTabStop(body)).toMatch(/^<a\b[^>]* href="#content"/);
		const content = withId(body, 'content');
		expect(content).toEqual([expect.stringContaining(' tabindex="-1"')]);
		expect(body.indexOf('<nav class="docs-sidebar"')).toBeLessThan(body.indexOf(content![0]));
		expect(withId(body, 'main')).toHaveLength(1);
	});

	it("goes to main on a docs URL's error page, which has no content column", () => {
		const body = renderLayout(
			'/[section=section]/[...slug]',
			'/docs/guides/missing',
			'<h1>Page not found</h1>',
			404
		);
		expect(firstTabStop(body)).toMatch(/^<a\b[^>]* href="#main"/);
	});

	// A heading named Main or Content would take the same id as a target.
	it("targets ids that no page's content uses", () => {
		const clashes = registry.pages
			.filter((page) => page.anchors.some((id) => id === 'main' || id === 'content'))
			.map((page) => page.path);
		expect(clashes).toEqual([]);
	});
});
