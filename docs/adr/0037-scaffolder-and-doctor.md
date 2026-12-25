# 0037: `create-lontar-app`, `lontar doctor` and config errors

- **Status:** Accepted
- **Date:** 2026-12-25
- **Accepted:** 2026-12-25 ([#554](https://github.com/handi7/lontar-cms/issues/554))

## Context

Starting with Lontar takes about ten steps from the README: packages, config, database, environment variables, the API
route, the admin page, its layout, types, the first migration and the first user. Each can go wrong in a way that shows up
later, somewhere else.

- A missing `baseURL` is a warning in the server log. A forgotten migration is a `500` on the first request.
- `LontarConfigError` lists every problem at once, but a message such as `Field "title" ...` does not say which `title`.
- A mistake the validators do not expect, such as a collection without `fields`, is a `TypeError` from inside Lontar.

This ADR decides three tools: one that creates a project, one that checks an existing one, and errors that say where the
problem is. It changes no code.

## Decision

### 1. `create-lontar-app`

```bash
npm create lontar-app@latest my-site
pnpm create lontar-app my-site --db postgres --database-url postgres://...
```

It asks for what the flags leave open: the folder and the database. With `--yes`, or without a terminal, it takes the
defaults (`my-lontar-app`, MySQL) instead of waiting for an answer.

| Flag                        | Meaning                                                            |
| --------------------------- | ------------------------------------------------------------------ |
| `--db mysql\|postgres`      | The database adapter.                                              |
| `--database-url <url>`      | Written to `.env`. The default matches the project's compose file. |
| `--pm npm\|pnpm\|yarn\|bun` | Package manager. Detected from the command that started it.        |
| `--no-install`              | Only write the files.                                              |
| `-y`, `--yes`               | Take the defaults for everything that is not given.                |

What it writes:

- a Next.js app with `lontar.config.ts`: `posts` with drafts, a `media` upload collection and a `site-settings` global
- the API route, the admin page, a home page and a post page
- local storage, `docker-compose.yml` for the chosen database, `.gitignore` and a README
- `.env` with a random `LONTAR_SECRET`, and `.env.example` without it

Then it installs the packages, generates the types and creates the first migration, none of which need a database. If the
database answers within a few seconds it also runs the migration. If not, it prints the remaining commands. That is a
normal outcome, not an error: most people start the database after creating the project.

Rules:

- The folder must be empty or missing. It never merges into an existing project.
- It does not start Docker, create a git repository, create a user or send telemetry.
- It has no dependencies, so `npm create` starts quickly. Prompts use `node:readline`.

### 2. The template ships inside the package

The template is `packages/create-lontar-app/template`, with small overlays per database. The generated `package.json` uses
`^<version of create-lontar-app>` for every `@lontar/*` package. All packages are released together with one version, so a
given version of the scaffolder always creates a project for the release it belongs to, and works offline apart from the
install.

`examples/next-blog` is not the template. It demonstrates every feature, and most of it would be deleted first.

### 3. `lontar doctor`

```text
$ pnpm lontar doctor
✓ Node.js 22.22.3
✓ @lontar/* packages are all 0.9.0
✓ Config is valid (5 collections, 1 global)
! LONTAR_SECRET is shorter than 32 characters
✓ Connected to MySQL
✗ 2 migrations have not been run
    Run `lontar migrate`
✓ The config matches the migrations
✗ lontar-types.ts is out of date
    Run `lontar generate:types`

2 problems, 1 warning
```

| Check       | Fails when                                                    | Warns when                                      |
| ----------- | ------------------------------------------------------------- | ----------------------------------------------- |
| Node.js     | older than `engines` of `@lontar/core`                        |                                                 |
| Packages    | installed `@lontar/*` versions differ                         |                                                 |
| Config      | it does not load or is invalid, with every issue and its path |                                                 |
| Environment |                                                               | the secret is short, or `LONTAR_URL` is not set |
| Database    | no connection                                                 |                                                 |
| Migrations  | some have not been run                                        | there are none yet                              |
| Schema      | the config has changes without a migration                    |                                                 |
| Types       | the generated file differs from what the config gives         | the file does not exist                         |

- The exit code is `1` when a check fails and `0` when there are only warnings, so it can run in CI.
- A check that depends on a failed one is reported as skipped. Without a valid config, only the first two run.
- It changes nothing: no files, no tables. It suggests the command that fixes a problem.
- It never prints the secret or a database URL. A connection error names the host and the error code.
- It accepts `--env-file` and `--migrations-dir`, like the other commands, and `--types <path>` for the types file.

### 4. Config errors name the path

```text
Invalid Lontar config:
  - collections.posts.fields.seo.fields.title.maxLength: text field "title" maxLength must be a positive integer.
  - globals.site-settings.webhooks[0].url: webhooks[0].url must be a valid http or https URL.
```

- A path is made of config keys. Collections, globals, blocks and tabs use their slug or label instead of an index, because
  that is what people search for: `collections.posts`, not `collections[0]`. Lists without a name use an index.
- `LontarConfigError` gets `details: { path: string; message: string }[]`. `issues` stays an array of strings, with the path
  in front, so code that prints it improves without a change.
- Shape mistakes (no `fields`, `undefined` in `collections`, a value that was not made with `f.*`) become issues with a path.
- `lontar` prints a `LontarConfigError` without a stack trace. The trace points into Lontar, not at the mistake.

## Alternatives considered

- **Download the template from GitHub**: it can be updated without a release, but a template for `main` breaks with
  released packages, and creating a project depends on GitHub being reachable.
- **Prompts for features** (localization, roles, S3): every option multiplies the projects that have to work. Two databases
  are tested in CI, and the rest is an edit to the config.
- **Ask for a framework**: the other adapters have example apps to copy. A second template can follow if people ask for it.
- **`lontar init` for an existing project**: it would have to edit files it did not write. The docs cover those steps.
- **`lontar doctor --fix`**: the fixes are migrations and generated files, which deserve to be run on purpose.
- **File and line numbers in config errors**: the config is a value by the time it is validated, so its position is gone.

## Consequences

- A new user goes from nothing to a running admin with one command and a database.
- The template has to be kept working. CI creates a project from the packed tarballs on both databases
  ([#565](https://github.com/handi7/lontar-cms/issues/565)).
- `create-lontar-app` is the first package outside the `@lontar` scope, so the release scripts must handle it.
- Every validator has to pass a path along. A validator without one is a type error.

## Implementation

1. [#556](https://github.com/handi7/lontar-cms/issues/556): paths in config errors.
2. [#557](https://github.com/handi7/lontar-cms/issues/557): `lontar doctor`.
3. [#564](https://github.com/handi7/lontar-cms/issues/564): `create-lontar-app`.
4. [#565](https://github.com/handi7/lontar-cms/issues/565): the check in CI.
