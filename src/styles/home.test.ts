import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// home.css loads with the home page only, so any other page that used one of its classes
// would render it unstyled.

const srcDir = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(join(srcDir, path), 'utf8');

const sources = readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
	.map((path) => path.split(sep).join('/'))
	.filter((path) => /\.(svelte|ts)$/.test(path) && !path.endsWith('.test.ts'));

/** The class names in a stylesheet's selectors. */
function selectorClasses(css: string): Set<string> {
	const classes = new Set<string>();
	const preludes = css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{/g);
	for (const [, prelude] of preludes) {
		if (prelude.trim().startsWith('@')) continue;
		for (const [, name] of prelude.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) classes.add(name);
	}
	return classes;
}

/** The words in a component's class attributes and class: directives. */
function markupClasses(source: string): Set<string> {
	const classes = new Set<string>();
	const attributes = source.matchAll(/\bclass(?::([\w-]+)|=("[^"]*"|\{[^}]*\}))/g);
	for (const [, directive, value] of attributes) {
		for (const word of (directive ?? value).match(/[\w-]+/g) ?? []) classes.add(word);
	}
	return classes;
}

/** The given route files and every component they render. */
function rendered(routes: string[]): Set<string> {
	const files = new Set<string>();
	const visit = (path: string) => {
		if (files.has(path)) return;
		files.add(path);
		for (const [, name] of read(path).matchAll(/from '\$lib\/components\/([\w-]+\.svelte)'/g)) {
			visit(`lib/components/${name}`);
		}
	};
	routes.forEach(visit);
	return files;
}

describe('home.css', () => {
	it('is imported by the home page only', () => {
		const importers = sources.filter((path) => /import '[./]*styles\/home\.css'/.test(read(path)));
		expect(importers).toEqual(['routes/+page.svelte']);
	});

	it('styles nothing that other pages render', () => {
		const homeClasses = selectorClasses(read('styles/home.css'));
		const otherRoutes = sources.filter(
			(path) =>
				/^routes\/(.+\/)?\+(page|layout|error)\.svelte$/.test(path) &&
				path !== 'routes/+page.svelte'
		);
		const misplaced = [...rendered(otherRoutes)].flatMap((path) =>
			[...markupClasses(read(path))]
				.filter((name) => homeClasses.has(name))
				.map((name) => `${path} uses .${name}`)
		);
		expect(misplaced).toEqual([]);
	});
});
