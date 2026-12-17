import { getGitHubRepoStats } from '$lib/server/github';
import type { LayoutServerLoad } from './$types';

// Every page is built ahead of time, with the GitHub stats as of the build.
export const prerender = true;

export const load: LayoutServerLoad = async () => {
	const github = await getGitHubRepoStats();

	return { github };
};
