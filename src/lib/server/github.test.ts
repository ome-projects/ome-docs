import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchGitHubRepoStats, UNKNOWN_STATS } from './github';

const env = vi.hoisted(() => ({ GITHUB_TOKEN: undefined as string | undefined }));
vi.mock('$env/dynamic/private', () => ({ env }));

const REPO_URL = 'https://api.github.com/repos/ome-projects/ome';
const RELEASE_URL = `${REPO_URL}/releases/latest`;

const repo = {
	full_name: 'ome-projects/ome',
	html_url: 'https://github.com/ome-projects/ome',
	stargazers_count: 512,
	forks_count: 64
};
const release = { tag_name: 'v0.1.4' };

type Reply = { status: number; body?: unknown } | Error;

/** Answers each GitHub API URL with a status and JSON body, or rejects like an unreachable host. */
function stubFetch(replies: Record<string, Reply>) {
	const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) => {
		const reply = replies[url];
		if (!reply) throw new Error(`unexpected request to ${url}`);
		if (reply instanceof Error) throw reply;
		return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status });
	});
	vi.stubGlobal('fetch', fetch);
	return fetch;
}

function authorization(init: RequestInit | undefined): string | null {
	return new Headers(init?.headers).get('authorization');
}

beforeEach(() => {
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	env.GITHUB_TOKEN = undefined;
});

describe('fetchGitHubRepoStats', () => {
	it('reads the stars, forks and latest release', async () => {
		stubFetch({
			[REPO_URL]: { status: 200, body: repo },
			[RELEASE_URL]: { status: 200, body: release }
		});
		expect(await fetchGitHubRepoStats()).toEqual({
			fullName: 'ome-projects/ome',
			url: 'https://github.com/ome-projects/ome',
			version: 'v0.1.4',
			stars: 512,
			forks: 64
		});
	});

	it('sends the token only when there is one, and bounds each request', async () => {
		const fetch = stubFetch({
			[REPO_URL]: { status: 200, body: repo },
			[RELEASE_URL]: { status: 200, body: release }
		});
		await fetchGitHubRepoStats('build-token');
		await fetchGitHubRepoStats();
		expect(fetch.mock.calls.map(([, init]) => authorization(init))).toEqual([
			'Bearer build-token',
			'Bearer build-token',
			null,
			null
		]);
		for (const [, init] of fetch.mock.calls) expect(init?.signal).toBeInstanceOf(AbortSignal);
	});

	it('keeps the counts when the repository has no release', async () => {
		stubFetch({
			[REPO_URL]: { status: 200, body: repo },
			[RELEASE_URL]: { status: 404 }
		});
		expect(await fetchGitHubRepoStats()).toMatchObject({ version: null, stars: 512, forks: 64 });
	});

	it('falls back to unknown stats when GitHub refuses', async () => {
		stubFetch({
			[REPO_URL]: { status: 403 },
			[RELEASE_URL]: { status: 403 }
		});
		expect(await fetchGitHubRepoStats()).toEqual(UNKNOWN_STATS);
	});

	it('falls back to unknown stats when GitHub is unreachable', async () => {
		stubFetch({
			[REPO_URL]: new TypeError('fetch failed'),
			[RELEASE_URL]: new TypeError('fetch failed')
		});
		expect(await fetchGitHubRepoStats()).toEqual(UNKNOWN_STATS);
	});
});

describe('getGitHubRepoStats', () => {
	// Each test loads a fresh module, since the module keeps one fetch for the whole build.
	async function load() {
		vi.resetModules();
		return (await import('./github')).getGitHubRepoStats;
	}

	it('fetches once with the token from the environment', async () => {
		env.GITHUB_TOKEN = 'build-token';
		const fetch = stubFetch({
			[REPO_URL]: { status: 200, body: repo },
			[RELEASE_URL]: { status: 200, body: release }
		});
		const getGitHubRepoStats = await load();

		const [first, second] = await Promise.all([getGitHubRepoStats(), getGitHubRepoStats()]);
		expect(await getGitHubRepoStats()).toBe(first);
		expect(second).toBe(first);
		expect(first.stars).toBe(512);
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(fetch.mock.calls.map(([, init]) => authorization(init))).toEqual([
			'Bearer build-token',
			'Bearer build-token'
		]);
		expect(console.warn).not.toHaveBeenCalled();
	});

	it('warns once and asks anonymously without a token', async () => {
		const fetch = stubFetch({
			[REPO_URL]: { status: 200, body: repo },
			[RELEASE_URL]: { status: 200, body: release }
		});
		const getGitHubRepoStats = await load();

		await getGitHubRepoStats();
		await getGitHubRepoStats();
		expect(console.warn).toHaveBeenCalledTimes(1);
		expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('GITHUB_TOKEN is not set'));
		expect(fetch.mock.calls.map(([, init]) => authorization(init))).toEqual([null, null]);
	});
});
