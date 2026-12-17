# OME website

Documentation site for [OME — Open Model Engine](https://github.com/ome-projects/ome). (Open Model Engine) is a Kubernetes operator for enterprise-grade management and serving of Large Language Models (LLMs)

**Live at [ome-project.org/docs](https://ome-project.org/docs/)**

## Develop

You need Node 22 or newer and pnpm 10.26 or newer.

```bash
pnpm install
pnpm dev
```

The site runs at http://localhost:5173/docs.

## Check

```bash
pnpm lint && pnpm check && pnpm test && pnpm build
```

Pages live in `src/lib/content/`, and `src/lib/config/nav.ts` orders them.
The Writing docs page, `src/lib/content/contributing/writing-docs.md`,
covers the syntax and style.

## Deploy

Every push to `main` runs `.github/workflows/deploy.yml`: build, and deploy to
the `ome` Cloudflare Pages project. The production URL is
https://ome-project.org/docs; the project's `pages.dev` address is the
underlying origin. The root of either redirects into `/docs` (`_redirects`).

The build prerenders every page, so Cloudflare serves the site as static
files, and the Worker only answers addresses outside `/docs` (`routes` in
`svelte.config.js`). The header badge and the since labels show the stars,
forks and latest release of ome-projects/ome that the build read from the
GitHub API. To keep them current, the workflow also runs every day, and when it
receives an `ome-release` repository dispatch. It passes the job's token to the
build as `GITHUB_TOKEN`. A local build uses `GITHUB_TOKEN` from the
environment if it's set, and otherwise shares GitHub's 60-requests-per-hour
limit for unauthenticated clients. When GitHub can't be reached, the build
still succeeds, and the badge hides its counts.

### The old address

The Hugo site at https://ome-projects.github.io/ome is replaced by pages that
forward to this site. `scripts/legacy-site.ts` writes them from
`redirects.json`: one per Hugo page, plus the root, the search page and a
`404.html`. The Pages workflow of ome-projects/ome runs it on a checkout of
this repository and publishes the result, so a change to `redirects.json`
reaches the old address with that workflow's next run.

### Set up once

Log in with `pnpm exec wrangler login` to the Cloudflare account that holds
the `ome-project.org` zone, then:

1. Create the project and deploy once:
   `pnpm exec wrangler pages project create ome --production-branch main`, then
   `pnpm run deploy`. The site is now at the project's `pages.dev` address.
2. In this GitHub repository, create the `production` environment with the
   secrets `CLOUDFLARE_API_TOKEN` (Pages edit permission on the account) and
   `CLOUDFLARE_ACCOUNT_ID`. From then on every push to `main` deploys.
3. Add `ome-project.org` as a custom domain of the Pages project, in the
   Cloudflare dashboard under Workers & Pages → ome → Custom domains. The zone
   is in the same account, so Cloudflare adds the DNS record and the
   certificate itself. Add `www.ome-project.org` the same way if it should
   work too.
4. In ome-projects/ome, replace the Hugo build in `.github/workflows/pages.yml`
   with a run of `scripts/legacy-site.ts` (see The old address), so the old
   address forwards here from its next deployment.
5. Optionally, so that a release shows here without waiting for the daily
   run, have the release workflow of ome-projects/ome send the `ome-release`
   dispatch, with a token that can write to this repository:
   `gh api repos/ome-projects/ome-docs/dispatches -f event_type=ome-release`.
