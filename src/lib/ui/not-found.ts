/**
 * Turns the last segment of an address into a search query, so a page that
 * moved, such as /guides/serve-from-pvc, can be found with "serve from pvc".
 */
export function searchGuess(pathname: string): string {
	const segment = pathname.split('/').filter(Boolean).at(-1) ?? '';
	try {
		return decodeURIComponent(segment).replaceAll('-', ' ');
	} catch {
		return segment.replaceAll('-', ' ');
	}
}
