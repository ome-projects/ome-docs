import type MiniSearch from 'minisearch';
import { indexOptions } from './search-options';
import type { SearchEntry } from './types';

export type SearchHit = Pick<
	SearchEntry,
	'route' | 'title' | 'sectionLabel' | 'group' | 'description' | 'status'
>;

export type Search = (query: string, limit?: number) => SearchHit[];

/** Searches a loaded index, ranked: all terms first, any term if that finds nothing. */
export function createSearch(index: MiniSearch<SearchEntry>): Search {
	return (query, limit = 20) => {
		const text = query.trim();
		if (text === '') return [];
		let results = index.search(text, { combineWith: 'AND' });
		if (results.length === 0) results = index.search(text, { combineWith: 'OR' });
		return results.slice(0, limit).map((result) => ({
			route: result.route,
			title: result.title,
			sectionLabel: result.sectionLabel,
			group: result.group,
			description: result.description,
			status: result.status
		}));
	};
}

let loading: Promise<Search> | null = null;

/**
 * Fetches /search.json and loads the index once per page load. MiniSearch is
 * imported then too, so pages don't load it until someone searches. A failed
 * fetch is retried on the next call.
 */
export function loadSearch(base: string, fetcher: typeof fetch = fetch): Promise<Search> {
	loading ??= Promise.all([
		import('minisearch'),
		fetcher(`${base}/search.json`).then((response) => {
			if (!response.ok) throw new Error(`search index request failed: ${response.status}`);
			return response.text();
		})
	])
		.then(([{ default: MiniSearch }, json]) =>
			createSearch(MiniSearch.loadJSON<SearchEntry>(json, indexOptions))
		)
		.catch((error: unknown) => {
			loading = null;
			throw error;
		});
	return loading;
}
