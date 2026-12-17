# AGENTS.md

Guidance for coding agents (Claude Code, Codex, and others) working in this repository.

## What this is

The OME documentation site: a SvelteKit app on Cloudflare Pages, served at `ome-project.org/docs`. The build prerenders every page, so the site is static files; the Worker only answers addresses outside `/docs`. OME (Open Model Engine) is a Kubernetes operator for serving large language models, and it lives in [ome-projects/ome](https://github.com/ome-projects/ome).

It replaced the Hugo site in `site/` of ome-projects/ome, whose old address now forwards here. Those pages stay there only for the drift report until they are removed; a fix goes here.

## Common commands

Use Node 22 or newer and pnpm 10.26 or newer.

- `pnpm install`, then `pnpm dev` — the site at http://localhost:5173/docs.
- `pnpm lint` — prettier and eslint. `pnpm format` fixes formatting.
- `pnpm test` — vitest. It also renders every page and checks links, the navigation, `redirects.json` and the search index.
- `pnpm check` — `wrangler types` and svelte-check.
- `pnpm build` — the production build.
- Single test: `pnpm exec vitest run src/lib/docs/checks.test.ts -t "<name>"`.

Run `pnpm lint && pnpm check && pnpm test && pnpm build` before submitting.

## Layout

- `src/lib/content/` — the pages: Markdown with front matter (`title`, `navLabel`, `description`, `status`, `since`, `generated`). Follow `src/lib/content/contributing/writing-docs.md` for style and syntax.
- `src/lib/config/nav.ts` — the sidebar order. Every page is listed once.
- `src/lib/config/site.ts` — repository identity. `repo` is the product repository (GitHub badge, latest release, issues). `docsRepo` is this one (Edit and source links).
- `src/lib/markdown/` — the build-time Markdown renderer, a Vite plugin.
- `src/lib/docs/` — the page registry, the content checks and the search index.
- `src/lib/server/` — server code, which runs while the pages prerender: the GitHub repository stats.
- `redirects.json` — maps each Hugo page in ome-projects/ome to the page that replaces it. `scripts/legacy-site.ts` turns it into the forwarding pages served at the old address.
- `src/lib/components/HomeWhy.svelte` — includes the home page's adopters list. It mirrors `ADOPTERS.md` in ome-projects/ome, which is the list of record.
- `hack/nightly-docs/` — the nightly documentation automation, run by `.github/workflows/nightly-docs.yml`, `docs-pr-maintenance.yml` and `docs-pr-worker.yml`. It reads OME's code history from a checkout at `ome.ref` and opens one-concern documentation PRs here. `move-ome-pin.yml` opens the pull request that moves `ome.ref` to OME's newest commit. Its `README.md` covers the design. After changing it, run `python3 -m unittest discover -s hack/nightly-docs -p '*_test.py'` (needs `hack/nightly-docs/maintenance-requirements.txt`).
- `.github/workflows/deploy.yml` — deploys every push to `main` to the `ome` Cloudflare Pages project, and redeploys daily so the GitHub stats and the since labels stay current. The README's Deploy section covers the setup.
- `hack/genref/` — the API reference generator: `generate.sh`, the genref version it installs, `config.yaml` and the page templates. It needs a checkout of ome-projects/ome only for the Go types.

## Checks that use OME's code

`.github/workflows/website.yml` checks out ome-projects/ome at the commit in `ome.ref` and runs its tools against this repository:

- **YAML examples** — every `yaml` block in a page is checked against OME's CRDs. Fix a failing example; `check=skip` is only for the cases the Writing docs page lists.
- **API reference** — `src/lib/content/reference/api/ome.v1beta1.md` is generated from the Go types in `pkg/apis/ome/v1beta1` of ome-projects/ome. Never edit it by hand. To change it, change the doc comments there, then move `ome.ref` and regenerate the page. CONTRIBUTING.md has the commands.

The docs describe OME's `main` branch. Check every field, default, flag and output against the code in ome-projects/ome, not against the Hugo pages.

## Conventions

### Commits

- Always DCO sign off (`git commit -s`); every commit carries a `Signed-off-by:` trailer.
- Author and sign-off identity must be the GitHub noreply address from `git config user.name` / `user.email` (`<id>+<user>@users.noreply.github.com`) — never a real email address.
- Never include AI attribution: no `Co-Authored-By: Claude` (or any `noreply@anthropic.com`) trailers, no "Generated with ..." lines, in commit messages or PR bodies.

### Pull requests

- PR titles must carry one prefix: `[Docs]`, `[CI/Tests]` or `[Misc]`. Keep commit titles ≤52 characters.
- Pull requests are squash-merged.
