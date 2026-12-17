import type { Options } from 'minisearch';
import type { SearchEntry } from './types';

// A generated page's scores are scaled by this. The API reference is many times
// longer than any other page, and each of its type names that starts with a query
// word, such as RolloutPolicy for "rollout", adds a prefix match. It outranked
// pages whose titles match.
export const GENERATED_PAGE_BOOST = 0.4;

/**
 * MiniSearch options for the search index. The build indexes the pages with them,
 * and the browser loads the index with them: a serialized index doesn't carry its
 * options, and a function such as `boostDocument` can't be serialized.
 */
export const indexOptions: Options<SearchEntry> = {
	fields: ['title', 'headings', 'description', 'body'],
	// Results show these, and boostDocument reads `generated`.
	storeFields: ['route', 'title', 'sectionLabel', 'group', 'description', 'status', 'generated'],
	searchOptions: {
		boost: { title: 5, headings: 2, description: 2 },
		boostDocument: (_id, _term, stored) => (stored?.generated ? GENERATED_PAGE_BOOST : 1),
		prefix: true,
		fuzzy: 0.2
	}
};
