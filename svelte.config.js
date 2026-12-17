import adapter from '@sveltejs/adapter-cloudflare';

const base = '/docs';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	compilerOptions: {
		// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
		runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true)
	},
	kit: {
		adapter: adapter({
			// Every page is prerendered, so no address under the base needs the
			// Worker: Cloudflare serves the files, and 404.html, the 404 route,
			// where there's no file. The Worker answers only the rest, which
			// src/hooks.server.ts turns away; the sources in _redirects stay
			// out of it so that the redirects apply. Exclude wins over include,
			// so a route that has to run at request time needs these narrowed.
			routes: {
				include: ['/*'],
				exclude: [base, `${base}/*`, '<redirects>']
			}
		}),
		paths: {
			base
		}
	}
};

export default config;
