import { describe, expect, it } from 'vitest';
import { searchGuess } from './not-found';

describe('searchGuess', () => {
	it.each([
		['/docs/guides/serve-from-pvc', 'serve from pvc'],
		['/docs/guides/serve-from-pvc/', 'serve from pvc'],
		['/docs/reference/kubectl%20ome', 'kubectl ome'],
		['/docs/guides/100%-gpu', '100% gpu'],
		['/', '']
	])('searches %s for "%s"', (pathname, query) => {
		expect(searchGuess(pathname)).toBe(query);
	});
});
