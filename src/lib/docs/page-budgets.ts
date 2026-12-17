/** Most words of prose, code blocks aside, that a page that isn't generated may have. */
export const PAGE_WORD_LIMIT = 8000;

/**
 * Pages that were already longer than the limit when it came in, each with
 * the most words it may grow to: about 5% more, room to correct it but not
 * to keep adding to it. Split such a page by task, then remove it here; never
 * add a page or raise a cap.
 */
export const pageWordCaps: ReadonlyMap<string, number> = new Map([
	['guides/operate-ome/configure-the-controller.md', 9900], // 9,374 words when the limit came in
	['guides/operate-ome/accelerator-quota.md', 9700], // 9,215 words when the limit came in
	['reference/api/labels-and-annotations.md', 9100] // 8,656 words when the limit came in
]);
