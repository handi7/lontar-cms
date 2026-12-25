# React Router example with Lontar CMS

A small site with [`@lontar/react-router`](../../packages/react-router): the API at `/api`, the admin at `/admin`, and two pages that read posts through the Local API. For everything else Lontar can do, see [`examples/next-blog`](../next-blog).

## Run it

From the root of the repository:

```bash
pnpm install
pnpm build
pnpm db:up:mysql
docker exec lontar-mysql mysql -ulontar -plontar -e 'CREATE DATABASE IF NOT EXISTS lontar_test_react_router'
```

Then in this folder:

```bash
cp .env.example .env
pnpm migrate
pnpm dev --port 3000
```

Open http://localhost:3000/admin and create the first user.

## Where things are

- `lontar.config.ts`: a `posts` collection with drafts and a slug, and a `media` collection for uploads
- `app/routes/api.ts`: the adapter
- `app/routes/admin.tsx`: the admin
- `app/routes/home.tsx`, `app/routes/post.tsx`: pages with a `loader` that calls `getLontar(config)`
- `e2e/app.spec.ts`: signs in, uploads an image, publishes a post and checks it on the site

## Test it

```bash
pnpm build
pnpm test:e2e
```
