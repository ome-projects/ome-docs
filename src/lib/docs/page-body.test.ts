import { describe, expect, it } from 'vitest';
import { loadBody, type HtmlModules } from './page-body';

const html: Record<string, string> = {
	'guides/a.md': '<h2 id="x">X<span class="doc-since" data-since="v1.3">Since v1.3</span></h2>',
	'guides/b.md': ''
};

const loaded: string[] = [];
const bodies: HtmlModules = Object.fromEntries(
	Object.entries(html).map(([path, body]) => [
		`/src/lib/content/${path}`,
		async () => {
			loaded.push(path);
			return body;
		}
	])
);

describe('loadBody', () => {
	it('labels since badges against the latest release', async () => {
		await expect(loadBody({ path: 'guides/a.md', status: null }, 'v1.2.2', bodies)).resolves.toBe(
			'<h2 id="x">X<span class="doc-since doc-since--unreleased" data-since="v1.3">Unreleased: coming in v1.3</span></h2>'
		);
	});

	it('falls back to neutral labels when the latest release is unknown', async () => {
		await expect(loadBody({ path: 'guides/a.md', status: null }, null, bodies)).resolves.toContain(
			'<span class="doc-since doc-since--unknown" data-since="v1.3">Since v1.3</span>'
		);
	});

	it('gives drafts no body without loading their module', async () => {
		loaded.length = 0;
		await expect(
			loadBody({ path: 'guides/b.md', status: 'draft' }, 'v1.2.2', bodies)
		).resolves.toBe('');
		expect(loaded).toEqual([]);
	});

	it('fails for a page without an HTML module', async () => {
		await expect(loadBody({ path: 'guides/c.md', status: null }, 'v1.2.2', bodies)).rejects.toThrow(
			'no HTML module for guides/c.md'
		);
	});
});
