import { describe, expect, it } from 'vitest';
import { canonicalUrl } from './site';

describe('canonicalUrl', () => {
	it('puts a served path on the production origin', () => {
		expect(canonicalUrl('/docs/')).toBe('https://ome-project.org/docs/');
		expect(canonicalUrl('/docs/guides/deploy-models')).toBe(
			'https://ome-project.org/docs/guides/deploy-models'
		);
	});

	it('keeps a path that starts with two slashes on the production host', () => {
		expect(canonicalUrl('//example.com/docs')).toBe('https://ome-project.org//example.com/docs');
	});
});
