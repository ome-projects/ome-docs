import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import MiniSearch from 'minisearch';
import { describe, expect, it } from 'vitest';
import { nav } from '$lib/config/nav';
import { renderPage, type RenderedPage } from '$lib/markdown/render';
import {
	checkExampleModels,
	checkLinks,
	checkNav,
	checkPageLengths,
	checkRedirects,
	checkSearchIndex
} from './checks';
import { pagesWithLlamaExamples } from './example-models';
import { PAGE_WORD_LIMIT, pageWordCaps } from './page-budgets';
import { createRegistry } from './registry';
import { redirects } from './redirects';
import { buildSearchIndex, serializeSearchIndex } from './search';
import { createSearch } from './search-client';
import { GENERATED_PAGE_BOOST, indexOptions } from './search-options';
import type { SearchEntry } from './types';

// Renders every page the way the build does and runs every content check,
// so `pnpm test` reports all content errors at once.

const contentDir = fileURLToPath(new URL('../content', import.meta.url));
const staticDir = fileURLToPath(new URL('../../../static', import.meta.url));

function markdownFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) return markdownFiles(full);
		return entry.name.endsWith('.md') ? [full] : [];
	});
}

const rendered = new Map<string, RenderedPage>();
const sources = new Map<string, string>();
const renderErrors: string[] = [];
for (const file of markdownFiles(contentDir)) {
	const path = relative(contentDir, file).split(sep).join('/');
	const source = readFileSync(file, 'utf8');
	sources.set(path, source);
	try {
		rendered.set(
			path,
			renderPage(source, {
				path,
				basePath: '/ome',
				assetExists: (publicPath) => existsSync(join(staticDir, publicPath))
			})
		);
	} catch (error) {
		renderErrors.push((error as Error).message);
	}
}
const registry = createRegistry(
	[...rendered.values()].map((page) => page.meta),
	async (path) => rendered.get(path)!.html
);

describe('content', () => {
	it('renders every page', () => {
		expect(renderErrors).toEqual([]);
	});

	it('lists every page in nav.ts', () => {
		expect(checkNav(nav, registry.pages)).toEqual([]);
	});

	it('resolves every internal link and anchor', () => {
		expect(checkLinks(registry.pages)).toEqual([]);
	});

	it('keeps Llama out of new YAML examples', () => {
		expect(checkExampleModels(sources, pagesWithLlamaExamples)).toEqual([]);
	});

	it('keeps every page within its word limit', () => {
		const lengths = [...rendered.entries()].map(([path, page]) => ({
			path,
			words: page.searchText.split(/\s+/).filter(Boolean).length,
			generated: page.meta.generated
		}));
		expect(checkPageLengths(lengths, PAGE_WORD_LIMIT, pageWordCaps)).toEqual([]);
	});

	it('keeps redirects.json consistent', () => {
		expect(checkRedirects(redirects, registry.pages)).toEqual([]);
	});

	it('indexes every page for search', async () => {
		const entries = await buildSearchIndex(
			registry.pages,
			nav,
			async (path) => rendered.get(path)!.searchText
		);
		expect(checkSearchIndex(entries, registry.pages)).toEqual([]);
	});

	// Indexing every page twice takes over a second, and grows with the content.
	it('ranks search results as an index built in the browser', { timeout: 60_000 }, async () => {
		const entries = await buildSearchIndex(
			registry.pages,
			nav,
			async (path) => rendered.get(path)!.searchText
		);
		// The browser used to index the entries itself, and found generated pages by id.
		const generated = new Set(entries.filter((entry) => entry.generated).map((entry) => entry.id));
		const inBrowser = new MiniSearch<SearchEntry>({
			...indexOptions,
			searchOptions: {
				...indexOptions.searchOptions,
				boostDocument: (id) => (generated.has(id) ? GENERATED_PAGE_BOOST : 1)
			}
		});
		inBrowser.addAll(entries);
		const expected = createSearch(inBrowser);
		const actual = createSearch(
			MiniSearch.loadJSON<SearchEntry>(serializeSearchIndex(entries), indexOptions)
		);

		// Every title, a prefix, typos, and terms that no page has together.
		const queries = [
			...entries.map((entry) => entry.title),
			'roll',
			'rolout',
			'acceleratr',
			'rollout qqqqqq'
		];
		for (const query of queries) {
			expect(actual(query, Infinity), query).toEqual(expected(query, Infinity));
		}
	});
});
