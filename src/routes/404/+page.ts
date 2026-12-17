import type { PageLoad } from './$types';

// SiteHeader reads notFound to mark no section as current.
export const load: PageLoad = () => ({ title: 'Page not found', notFound: true });
