import { site } from '$lib/config/site';
import { registry } from '$lib/docs/pages';
import { sitemap } from '$lib/docs/sitemap';
import type { RequestHandler } from './$types';

export const prerender = true;

export const GET: RequestHandler = () =>
	new Response(sitemap(registry.pages, site.url), {
		headers: { 'Content-Type': 'application/xml' }
	});
