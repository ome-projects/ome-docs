import { describe, expect, it } from 'vitest';
import {
	checkExampleModels,
	checkLinks,
	checkNav,
	checkPageLengths,
	checkRedirects,
	checkSearchIndex
} from './checks';
import { SECTION_IDS } from './paths';
import { testPage } from './testing';
import type { NavSection, SearchEntry } from './types';

const landings = SECTION_IDS.map((id) => testPage(`${id}/index.md`));
const emptyNav = (): NavSection[] => SECTION_IDS.map((id) => ({ id, label: id, groups: [] }));

describe('checkNav', () => {
	it('passes when every page is listed once', () => {
		const nav = emptyNav();
		nav[1].groups.push({ label: 'Deploy models', pages: ['deploy-models/a.md'] });
		expect(checkNav(nav, [...landings, testPage('guides/deploy-models/a.md')])).toEqual([]);
	});

	it('reports every problem', () => {
		const nav = emptyNav().filter((section) => section.id !== 'contributing');
		nav[1].groups.push(
			{ label: 'A', pages: ['deploy-models/a.md', 'deploy-models/gone.md', 'index.md'] },
			{ label: 'B', pages: ['deploy-models/a.md'] }
		);
		const pages = [
			...landings.filter((page) => page.section !== 'reference'),
			testPage('guides/deploy-models/a.md'),
			testPage('guides/networking/unlisted.md')
		];
		expect(checkNav(nav, pages)).toEqual([
			'section "reference" has no landing page reference/index.md',
			'nav.ts must list section "contributing" once, not 0 times',
			'nav.ts lists guides/deploy-models/gone.md, which does not exist',
			'nav.ts lists guides/index.md; section landing pages are implicit and groups have no index page',
			'guides/deploy-models/a.md is listed 2 times in nav.ts',
			'guides/networking/unlisted.md is not in nav.ts'
		]);
	});
});

describe('checkLinks', () => {
	it('checks targets and anchors', () => {
		const pages = [
			testPage('guides/a.md', {
				links: [
					{ route: 'concepts/b', anchor: 'storage' },
					{ route: 'concepts/b', anchor: 'nope' },
					{ route: 'concepts/b', anchor: null },
					{ route: 'concepts/missing', anchor: null },
					{ route: 'concepts/draft', anchor: 'x' },
					{ route: 'guides/a', anchor: 'self' }
				],
				anchors: ['self']
			}),
			testPage('concepts/b.md', { anchors: ['storage'] }),
			testPage('concepts/draft.md', { status: 'draft' })
		];
		expect(checkLinks(pages)).toEqual([
			'guides/a.md: the link to /concepts/b#nope: concepts/b.md has no id "nope"',
			'guides/a.md: the link to /concepts/missing does not match any page',
			'guides/a.md: the link to /concepts/draft#x points into concepts/draft.md, a draft with no headings yet; link to the page without an anchor'
		]);
	});
});

describe('checkRedirects', () => {
	const pages = [
		testPage('concepts/written.md'),
		testPage('concepts/draft.md', { status: 'draft' })
	];

	it('passes a consistent table', () => {
		expect(
			checkRedirects(
				[
					{
						old: 'concepts/a.md',
						new: 'concepts/written.md',
						rewrittenFrom: '0123456789abcdef0123456789abcdef01234567'
					},
					{ old: 'concepts/b.md', new: 'concepts/draft.md', rewrittenFrom: null }
				],
				pages
			)
		).toEqual([]);
	});

	it('reports every problem', () => {
		expect(
			checkRedirects(
				[
					{ old: 'concepts/a', new: 'concepts/draft.md', rewrittenFrom: null },
					{ old: 'concepts/b.md', new: 'concepts/gone.md', rewrittenFrom: null },
					{ old: 'concepts/b.md', new: 'concepts/written.md', rewrittenFrom: null },
					{ old: 'concepts/c.md', new: 'concepts/draft.md', rewrittenFrom: 'abc1234' },
					{ old: 'concepts/d.md', new: 'concepts/written.md', rewrittenFrom: 'HEAD' }
				],
				pages
			)
		).toEqual([
			'redirects.json entry "concepts/a": "old" must be a Hugo page path ending in .md',
			'redirects.json entry "concepts/b.md": "new" page concepts/gone.md does not exist',
			'redirects.json entry "concepts/b.md": "old" appears more than once',
			'redirects.json entry "concepts/b.md": concepts/written.md is written, so set "rewrittenFrom" to the 8-character hash of the last commit that changed the old page (in a clone of ome-projects/ome: git log -1 --abbrev=8 --format=%h HEAD -- site/content/en/docs/concepts/b.md)',
			'redirects.json entry "concepts/c.md": concepts/draft.md is a draft, so "rewrittenFrom" must be null',
			'redirects.json entry "concepts/d.md": "rewrittenFrom" must be a commit SHA'
		]);
	});
});

describe('checkSearchIndex', () => {
	it('wants one entry per page', () => {
		const entry = (route: string) => ({ route }) as SearchEntry;
		const pages = [testPage('guides/a.md'), testPage('guides/b.md')];
		expect(checkSearchIndex([entry('guides/a'), entry('guides/b')], pages)).toEqual([]);
		expect(
			checkSearchIndex([entry('guides/a'), entry('guides/a'), entry('guides/x')], pages)
		).toEqual([
			'search entry /guides/a appears more than once',
			'search entry /guides/x does not match any page',
			'guides/b.md is missing from the search index'
		]);
	});
});

describe('checkExampleModels', () => {
	const yaml = (body: string) =>
		['Text.', '', '```yaml title="isvc.yaml"', body, '```', ''].join('\n');

	it('reports a Llama model in a YAML example', () => {
		const sources = new Map([['guides/a.md', yaml('model:\n  name: llama-3-2-1b-instruct')]]);
		expect(checkExampleModels(sources, new Set())).toEqual([
			'guides/a.md:3: a YAML example uses a Llama model; use the example models from the Writing docs page'
		]);
	});

	it('passes the example models, pages still listed, and other blocks', () => {
		const sources = new Map([
			['guides/a.md', yaml('model:\n  name: qwen3-8b')],
			['guides/b.md', yaml('model:\n  name: llama-3-2-1b-instruct')],
			['guides/c.md', '```bash\nkubectl get basemodel llama-3-2-1b-instruct\n```\n'],
			['guides/d.md', '````markdown\n```yaml\nname: llama\n```\n````\n']
		]);
		expect(checkExampleModels(sources, new Set(['guides/b.md']))).toEqual([]);
	});
});

describe('checkPageLengths', () => {
	const caps = new Map([['guides/long.md', 9000]]);

	it('passes pages within the limit, capped pages within their cap, and generated pages', () => {
		const pages = [
			{ path: 'guides/a.md', words: 8000, generated: false },
			{ path: 'guides/long.md', words: 9000, generated: false },
			{ path: 'reference/api/ome.v1beta1.md', words: 40000, generated: true }
		];
		expect(checkPageLengths(pages, 8000, caps)).toEqual([]);
	});

	it('reports a page over the limit and a capped page over its cap', () => {
		const pages = [
			{ path: 'guides/a.md', words: 8001, generated: false },
			{ path: 'guides/long.md', words: 9001, generated: false }
		];
		expect(checkPageLengths(pages, 8000, caps)).toEqual([
			'guides/a.md: 8001 words of prose, over its limit of 8000; split the page by task, as the Writing docs page describes',
			'guides/long.md: 9001 words of prose, over its limit of 9000; split the page by task, as the Writing docs page describes'
		]);
	});
});
