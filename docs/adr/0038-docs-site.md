# 0038: The docs site, and where the spec lives

- **Status:** Accepted
- **Date:** 2026-12-25
- **Accepted:** 2026-12-25 ([#555](https://github.com/handi7/lontar-cms/issues/555))

## Context

All user documentation is in `README.md`: more than 1,400 lines, from the installation to rate limiting. There is no search,
no page to link to, and npm shows one long page. `AGENTS.md` calls the README the spec for the public API, so every design
issue adds to it.

The ADRs are in `docs/adr`, with `docs/scope.md` and `docs/releasing.md` next to them. Users who want to know why something
works as it does have to find them on GitHub.

VitePress 1.6.4 was tried on a copy of `docs/`. It built the existing files in about five seconds without changing them,
and stopped on three links that point outside the folder or to a folder.

## Decision

### 1. VitePress, in `docs/`

`docs/` becomes a private workspace package, `@lontar/docs`, with the site config in `docs/.vitepress`. The Markdown stays
where it is, so links between guides and ADRs work on GitHub and on the site.

- It reads plain Markdown. The pages stay readable on GitHub and in an editor, and no page needs a component.
- The build fails on a dead link by default. That setting stays on.
- Search is built in and runs in the browser, without an external service.
- It brings its own Vite and Vue, which are used only to build the docs. Nothing that is published depends on them.

`docs/releasing.md` is for maintainers and is left out of the site.

### 2. The guides become the spec

| Document      | Contains                                                                                       |
| ------------- | ---------------------------------------------------------------------------------------------- |
| `docs/guide/` | The public API, one page per topic. This is the spec.                                          |
| `docs/adr/`   | Why it is like that.                                                                           |
| `README.md`   | What Lontar is, `create-lontar-app`, one short config example, and links to the guides.        |
| `AGENTS.md`   | Rules for working on the repository. It names `docs/guide/` as the spec instead of the README. |

Nothing is documented twice. When the text moves ([#567](https://github.com/handi7/lontar-cms/issues/567)), it leaves the
README in the same pull request. A design issue then changes a guide, with the same "Target API" note until it lands.

### 3. The API reference is generated

A script turns an OpenAPI document ([ADR 0034](0034-openapi-document.md)) into Markdown pages before the build. They are
not committed.

The document depends on the config, so the reference uses a small one made for it: one collection with drafts and
localization, one upload collection and one global. Its introduction says that a project's own routes and fields are in its
own `/api/_lontar/openapi.json`.

### 4. One version per minor release

- `/` is the latest release, `/next/` is `main`, and `/v0.9/` is the last patch of an older minor.
- Each deploy builds all of them from their git tags, for the latest three minors. There is no copy of old docs in the
  repository and no branch with build output.
- The first version is the first release that contains the site. Older releases have only their README.
- A page of an older version, or of `/next/`, says so at the top and links to the latest.

A correction to the docs of a released version needs a patch release. Until 1.0 that is acceptable, because releases are
frequent.

### 5. Hosting and CI

- GitHub Pages, deployed by a workflow on pushes to `main` that change `docs/`, and after a release. It runs only when the
  repository variable `DOCS_DEPLOY` is `true`, because Pages has to be enabled in the repository settings first.
- The base path comes from an environment variable, so a custom domain later needs no change to the pages.
- CI builds the site on every pull request, including the ones that change only documentation. Those run `format:check` and
  the docs build, and nothing else.

## Alternatives considered

- **Starlight**: also good for this, with a more complete design. It needs Astro 7 and Node 22.23.4, newer than what Lontar
  requires, and `title` frontmatter in every file, including all ADRs.
- **Docusaurus**: has versioning built in, by copying every page into the repository for each version. It parses Markdown as
  MDX by default, where `{` and `<` in existing text are syntax.
- **Fumadocs**: a Next.js app to maintain, for pages that are only text.
- **A site in `apps/docs` that reads `../../docs`**: keeps `docs/` free of tooling, at the cost of links and assets that
  resolve differently on GitHub and on the site.
- **Keep the README as the spec and generate pages from it**: one source, but the README stays too long for npm and GitHub.
- **An embedded API viewer (Scalar, Swagger UI)**: adds a large script, its pages are not in the search, and trying requests
  is no use without a server. The docs explain how to open a project's own document in one.

## Consequences

- Every topic has its own page and link, and the README fits on a screen or two.
- `AGENTS.md`, the issue templates and links to README sections have to be updated when the guides move.
- A docs-only pull request takes a little longer, because it now installs the docs dependencies and builds the site.
- Links from `docs/` to files outside it have to be full GitHub URLs.
- The site is not public until a maintainer enables Pages and sets `DOCS_DEPLOY`.

## Implementation

1. [#566](https://github.com/handi7/lontar-cms/issues/566): the package, a getting started page, CI and the deploy workflow.
2. [#567](https://github.com/handi7/lontar-cms/issues/567): the guides, the short README and the new spec rule.
3. [#568](https://github.com/handi7/lontar-cms/issues/568): the API reference, the ADR index and versions.
