import { env } from '$env/dynamic/private';
import { site } from '$lib/config/site';

export type GitHubRepoStats = {
	fullName: string;
	url: string;
	version: string | null;
	// null when GitHub could not be reached, so the UI hides the count instead of showing 0.
	stars: number | null;
	forks: number | null;
};

const REPO = site.repo;
// A slow answer costs build time, not a reader's wait, so allow more than a request could.
const FETCH_TIMEOUT_MS = 10_000;

export const UNKNOWN_STATS: GitHubRepoStats = {
	fullName: REPO,
	url: `https://github.com/${REPO}`,
	version: null,
	stars: null,
	forks: null
};

function githubHeaders(token?: string): HeadersInit {
	const headers: Record<string, string> = {
		Accept: 'application/vnd.github+json',
		'User-Agent': 'ome-site',
		'X-GitHub-Api-Version': '2022-11-28'
	};
	if (token) headers.Authorization = `Bearer ${token}`;
	return headers;
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function fetchJson<T>(url: string, token?: string): Promise<T | null> {
	try {
		const response = await fetch(url, {
			headers: githubHeaders(token),
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
		});
		if (!response.ok) {
			const remaining = response.headers.get('x-ratelimit-remaining');
			const reset = response.headers.get('x-ratelimit-reset');
			console.warn(
				`[github] ${url} -> ${response.status} (rate limit remaining=${remaining}, reset=${reset})`
			);
			return null;
		}
		return (await response.json()) as T;
	} catch (error) {
		console.warn(`[github] ${url} failed: ${describeError(error)}`);
		return null;
	}
}

/** Reads the repository's stats from the GitHub API, or UNKNOWN_STATS when it can't be reached. */
export async function fetchGitHubRepoStats(token?: string): Promise<GitHubRepoStats> {
	const [repo, release] = await Promise.all([
		fetchJson<{
			full_name: string;
			html_url: string;
			stargazers_count: number;
			forks_count: number;
		}>(`https://api.github.com/repos/${REPO}`, token),
		fetchJson<{ tag_name: string }>(`https://api.github.com/repos/${REPO}/releases/latest`, token)
	]);

	if (!repo) return UNKNOWN_STATS;

	return {
		fullName: repo.full_name,
		url: repo.html_url,
		version: release?.tag_name ?? null,
		stars: repo.stargazers_count,
		forks: repo.forks_count
	};
}

let stats: Promise<GitHubRepoStats> | undefined;

/**
 * The stats the header badge and the since labels show. Every page is
 * prerendered, so this runs while the site builds, and all pages share one
 * fetch. GITHUB_TOKEN in the build's environment is optional: without it,
 * the requests share GitHub's 60-an-hour limit for unauthenticated clients.
 */
export function getGitHubRepoStats(): Promise<GitHubRepoStats> {
	if (!stats) {
		const token = env.GITHUB_TOKEN || undefined;
		if (!token) {
			console.warn(
				'[github] GITHUB_TOKEN is not set; unauthenticated requests share a 60/hour limit per IP'
			);
		}
		stats = fetchGitHubRepoStats(token);
	}
	return stats;
}
